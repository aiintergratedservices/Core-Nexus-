// Core Nexus data layer (Supabase-free). DRAFT — not wired into the API yet.
//
// The API is the ONLY database client. There is no RLS in the replacement
// schema, so every query that used to rely on a policy must pass through one
// of the actor checks in this module. The checks mirror the old
// nexus_private helpers (is_project_owner / is_project_member /
// can_view_participant), with the caller's account id passed explicitly
// instead of read from auth.uid().
//
// Connection: Neon pooled endpoint over TLS (DATABASE_URL set by the owner
// in the Vercel dashboard). Pool is small on purpose: Vercel serverless
// functions are short-lived and Neon counts connections against the
// project's CU budget. Use the -pooler host (PgBouncer) from Vercel.
import { Pool, type PoolClient, type QueryResultRow } from "pg";

export type PlanLimits = {
  plan: string;
  max_projects_per_account: number;
  max_members_per_project: number;
  message_retention_days: number;
  max_api_requests_per_minute: number;
};

export function createPool(env: NodeJS.ProcessEnv): Pool {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }
  return new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: { rejectUnauthorized: true },
  });
}

export async function query<T extends QueryResultRow>(
  pool: Pool,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await pool.connect();
  try {
    // Bound every query so a runaway statement cannot burn the CU budget.
    await client.query("SET LOCAL statement_timeout = '10s'");
    const result = await client.query<T>(text, params);
    return result.rows;
  } finally {
    client.release();
  }
}

export async function withTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------ actor checks
// The caller's account id comes from the verified JWT (sub). The owners
// table maps it to the internal owner id, exactly as ensure_core_nexus_owner
// did — except the subject is a parameter now, not auth.uid().

export async function ensureOwner(pool: Pool, authSubject: string): Promise<string> {
  const rows = await query<{ id: string }>(
    pool,
    `INSERT INTO owners(auth_subject) VALUES ($1)
     ON CONFLICT (auth_subject) DO UPDATE SET auth_subject = EXCLUDED.auth_subject
     RETURNING id`,
    [authSubject],
  );
  return rows[0].id;
}

export async function getOwnerId(pool: Pool, authSubject: string): Promise<string | null> {
  const rows = await query<{ id: string }>(
    pool,
    "SELECT id FROM owners WHERE auth_subject = $1 LIMIT 1",
    [authSubject],
  );
  return rows[0]?.id ?? null;
}

export async function isProjectOwner(
  pool: Pool,
  ownerId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await query<{ ok: boolean }>(
    pool,
    `SELECT EXISTS (
       SELECT 1 FROM projects p
       WHERE p.id = $2 AND p.owner_id = $1 AND p.archived_at IS NULL
     ) AS ok`,
    [ownerId, projectId],
  );
  return rows[0]?.ok === true;
}

export async function isProjectMember(
  pool: Pool,
  ownerId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await query<{ ok: boolean }>(
    pool,
    `SELECT (
       EXISTS (
         SELECT 1 FROM projects p
         WHERE p.id = $2 AND p.owner_id = $1 AND p.archived_at IS NULL
       ) OR EXISTS (
         SELECT 1 FROM project_memberships pm
         JOIN participants pt ON pt.id = pm.participant_id
         WHERE pm.project_id = $2 AND pt.owner_id = $1 AND pm.revoked_at IS NULL
       )
     ) AS ok`,
    [ownerId, projectId],
  );
  return rows[0]?.ok === true;
}

export async function requireProjectMember(
  pool: Pool,
  ownerId: string,
  projectId: string,
): Promise<void> {
  if (!(await isProjectMember(pool, ownerId, projectId))) {
    throw Object.assign(new Error("Outside your current project permissions."), {
      status: 403,
      code: "SCOPE_DENIED",
    });
  }
}

export async function requireProjectOwner(
  pool: Pool,
  ownerId: string,
  projectId: string,
): Promise<void> {
  if (!(await isProjectOwner(pool, ownerId, projectId))) {
    throw Object.assign(new Error("Only the project owner can do this."), {
      status: 403,
      code: "SCOPE_DENIED",
    });
  }
}

// ------------------------------------------------------ plan limits (door)
// Limits are rows in plan_limits, cached briefly in memory. Raising a paid
// tier later means updating rows, not shipping code.
const limitsCache = new Map<string, { limits: PlanLimits; at: number }>();
const LIMITS_CACHE_MS = 5 * 60 * 1000;

export async function getPlanLimits(pool: Pool, plan: string): Promise<PlanLimits> {
  const cached = limitsCache.get(plan);
  if (cached && Date.now() - cached.at < LIMITS_CACHE_MS) return cached.limits;
  const rows = await query<PlanLimits>(
    pool,
    "SELECT * FROM plan_limits WHERE plan = $1",
    [plan],
  );
  if (rows.length === 0) throw new Error(`Unknown plan: ${plan}`);
  limitsCache.set(plan, { limits: rows[0], at: Date.now() });
  return rows[0];
}

export async function countProjectsForOwner(pool: Pool, ownerId: string): Promise<number> {
  const rows = await query<{ n: string }>(
    pool,
    "SELECT COUNT(*)::text AS n FROM projects WHERE owner_id = $1 AND archived_at IS NULL",
    [ownerId],
  );
  return Number(rows[0]?.n ?? 0);
}

// ------------------------------------------------------------- usage meter
// Fire-and-forget: a metering failure must never fail the user's request.
// This is the hook a future paid tier reads; nothing bills from it yet.
export async function recordUsage(
  pool: Pool,
  event: {
    accountId: string;
    projectId?: string | null;
    eventType: string;
    quantity?: number;
  },
): Promise<void> {
  try {
    await query(
      pool,
      `INSERT INTO usage_events(account_id, project_id, event_type, quantity)
       VALUES ($1, $2, $3, $4)`,
      [event.accountId, event.projectId ?? null, event.eventType, event.quantity ?? 1],
    );
  } catch (error) {
    console.error("Usage metering failed (request still completed)", {
      eventType: event.eventType,
    });
  }
}
