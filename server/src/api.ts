// Core Nexus hosted API — Supabase-free.
//
// Data layer: Neon serverless Postgres via the `pg` pool in ./db.js.
// Auth: Core Nexus's own password auth (Argon2id + JWT) in ./auth.js and
// ./auth-routes.js. Agent identities (`cnx_agent_` tokens) are unchanged
// in shape — only the client underneath changed.
//
// Authorization: there is no RLS in the replacement schema. Every query
// that used to rely on a policy passes through an explicit actor check
// in ./db.js (isProjectMember / isProjectOwner / requireProjectMember /
// requireProjectOwner), mirroring the old policy predicates. The RPCs
// already enforce membership internally; they are called with the
// verified account id as p_actor_auth_subject (first parameter).
//
// Realtime is gone by design. GET messages and GET agent-tasks take an
// `?after=<id>` cursor and return rows created after it, oldest first,
// for polling catch-up (see RoomPoller on the app side).
import { createHash, randomBytes } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { Pool, QueryResultRow } from "pg";
import {
  createPool,
  query as dbQuery,
  ensureOwner,
  isProjectMember,
  isProjectOwner,
  requireProjectMember,
  requireProjectOwner,
  getPlanLimits,
  countProjectsForOwner,
  recordUsage,
} from "./db.js";
import {
  verifyAccessToken,
  signup,
  signin,
  refresh,
  signout,
  changePassword,
  recoverWithCode,
  requestPasswordReset,
  resetPassword,
  migrateFromSupabase,
  type AuthContext,
  type AuthResult,
} from "./auth-routes.js";
import type { AccessClaims } from "./auth.js";

type JsonRecord = Record<string, unknown>;
export type ApiDependencies = {
  env?: NodeJS.ProcessEnv;
  // Inject a pool in tests (a fake with the pg Pool interface). When absent,
  // one pool is created lazily from DATABASE_URL and reused for the life of
  // this handler instance.
  pool?: Pool;
  createPoolImpl?: (env: NodeJS.ProcessEnv) => Pool;
  verifyAccessTokenImpl?: (env: NodeJS.ProcessEnv, token: string) => Promise<AccessClaims | null>;
};

const MAX_BODY_BYTES = 100_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(["read_selected_context", "contribute", "critique", "invoke_provider"]);
const MESSAGE_KINDS = new Set(["human", "agent"]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function stringArray(value: unknown, maxItems = 50, maxItemLength = 256): value is string[] {
  return Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => boundedText(item, maxItemLength));
}

export function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/_-]+=*)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function normalizeApiPath(pathname: string): string {
  const path = pathname.replace(/^\/api\/v1(?=\/|$)/, "").replace(/\/+$/, "");
  return path || "/";
}

/**
 * Reconstruct the original nested API route after Vercel's rewrite dispatch.
 * The internal route is supplied by a rewrite, validated as path segments, and
 * removed from the query string before the shared API handler sees the request.
 */
export function resolveApiDispatchUrl(requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl, "http://localhost");
  } catch {
    return null;
  }
  const route = url.searchParams.get("__cnx_internal_route");
  if (!route || route.length > 1024 || route.startsWith("/") || route.includes("//")) return null;
  const normalizedRoute = route.endsWith("/") ? route.slice(0, -1) : route;
  const segments = normalizedRoute.split("/");
  if (segments.length < 2 || segments.length > 12 ||
      segments.some((segment) => !/^[A-Za-z0-9._~-]{1,256}$/.test(segment) || segment === "." || segment === "..")) {
    return null;
  }
  const query = new URLSearchParams(url.searchParams);
  query.delete("__cnx_internal_route");
  const suffix = query.toString();
  return `/api/v1/${segments.join("/")}${suffix ? `?${suffix}` : ""}`;
}

export function validateCreateProject(body: unknown): { name: string; description: string } | null {
  if (!isRecord(body) || !boundedText(body.name, 120)) return null;
  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 4000)) return null;
  return { name: body.name.trim(), description: typeof body.description === "string" ? body.description : "" };
}

export function validateAgentTaskCheckpoint(value: unknown): JsonRecord | null {
  if (!isRecord(value)) return null;
  if (!boundedText(value.completedWork, 4000) ||
      !boundedText(value.nextAction, 2000) ||
      !boundedText(value.resumePrompt, 4000) ||
      !["paused", "blocked", "completed"].includes(String(value.status)) ||
      !stringArray(value.changedFiles, 50, 256) ||
      !stringArray(value.testCommands, 20, 500) ||
      !stringArray(value.unresolvedQuestions, 20, 500) ||
      !stringArray(value.risks, 20, 500)) return null;
  if (value.testResults !== undefined && (typeof value.testResults !== "string" || value.testResults.length > 4000)) return null;
  if (value.branch !== undefined && (typeof value.branch !== "string" || value.branch.length > 255)) return null;
  if (value.artifactRef !== undefined && (typeof value.artifactRef !== "string" || value.artifactRef.length > 1024)) return null;
  if (value.commitSha !== undefined && value.commitSha !== "" &&
      (typeof value.commitSha !== "string" || !/^[0-9a-fA-F]{7,40}$/.test(value.commitSha))) return null;
  return {
    completedWork: value.completedWork.trim(),
    changedFiles: value.changedFiles,
    artifactRef: typeof value.artifactRef === "string" ? value.artifactRef : "",
    testCommands: value.testCommands,
    testResults: typeof value.testResults === "string" ? value.testResults : "",
    unresolvedQuestions: value.unresolvedQuestions,
    risks: value.risks,
    nextAction: value.nextAction.trim(),
    resumePrompt: value.resumePrompt.trim(),
    branch: typeof value.branch === "string" ? value.branch : "",
    commitSha: typeof value.commitSha === "string" ? value.commitSha : "",
    status: value.status
  };
}

export function validateVoiceConsent(body: unknown): {
  transcription: boolean;
  translation: boolean;
  synthesis: boolean;
  voice_preserving_dubbing: boolean;
} | null {
  if (!isRecord(body)) return null;
  const keys = ["transcription", "translation", "synthesis", "voicePreservingDubbing"] as const;
  if (!keys.every((key) => typeof body[key] === "boolean")) return null;
  if (body.voicePreservingDubbing === true && body.synthesis !== true) return null;
  return {
    transcription: body.transcription as boolean,
    translation: body.translation as boolean,
    synthesis: body.synthesis as boolean,
    voice_preserving_dubbing: body.voicePreservingDubbing as boolean
  };
}

function parseBody(req: VercelRequest): JsonRecord {
  const raw = req.body;
  if (raw === undefined || raw === null || raw === "") return {};
  let body: unknown = raw;
  if (typeof raw === "string" || Buffer.isBuffer(raw)) {
    const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw Object.assign(new Error("Request too large"), { status: 413 });
    try { body = JSON.parse(text); }
    catch { throw Object.assign(new Error("Invalid JSON"), { status: 400 }); }
  } else if (Buffer.byteLength(JSON.stringify(raw), "utf8") > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Request too large"), { status: 413 });
  }
  if (!isRecord(body)) throw Object.assign(new Error("A JSON object is required"), { status: 400 });
  return body;
}

function reply(res: VercelResponse, status: number, payload: unknown) {
  return res.status(status).json(payload);
}

function databaseFailure(res: VercelResponse, error: any) {
  // Explicit actor checks (requireProjectMember / requireProjectOwner) throw
  // with a status attached; honour it instead of turning a 403 into a 500.
  if (typeof error?.status === "number") {
    return reply(res, error.status, {
      error: {
        code: typeof error.code === "string" ? error.code : "FORBIDDEN",
        message: typeof error.message === "string" ? error.message : "The request could not be completed."
      }
    });
  }
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "42501") {
    return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
  }
  if (code === "23505") {
    return reply(res, 409, { error: { code: "CONFLICT", message: "That resource already exists." } });
  }
  if (code === "P0001") return reply(res, 409, { error: { code: "CONFLICT", message: "The task is no longer in a state that allows this action." } });
  if (code === "P0002") return reply(res, 404, { error: { code: "NOT_FOUND", message: "The requested task does not exist." } });
  if (["23514", "23503", "22P02", "22001", "22023"].includes(code)) {
    return reply(res, 400, { error: { code: "INVALID_REQUEST", message: "The request does not satisfy the resource requirements." } });
  }
  console.error("Core Nexus database operation failed", { code: code || "unknown" });
  return reply(res, 500, { error: { code: "INTERNAL_ERROR", message: "The request could not be completed." } });
}

function invalid(res: VercelResponse, message: string) {
  return reply(res, 400, { error: { code: "INVALID_REQUEST", message } });
}

// `?limit=` on cursor-pollable lists. Defaults to 100, clamped to 1..100.
function parseLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (raw === null) return 100;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 100;
  return Math.min(100, Math.max(1, n));
}

type AgentAuthRow = {
  credential_id: string;
  project_id: string;
  participant_id: string;
  display_name: string;
  role: string;
  scopes: string[];
  expires_at: string | Date;
};

export function createApiHandler(dependencies: ApiDependencies = {}) {
  const env = dependencies.env ?? process.env;
  const verifyToken = dependencies.verifyAccessTokenImpl ?? verifyAccessToken;

  // One pool per handler instance, created lazily on first database use so
  // public routes (health) and rejected requests never open a connection.
  let lazyPool: Pool | null = null;
  const getPool = (): Pool => {
    if (dependencies.pool) return dependencies.pool;
    if (!lazyPool) lazyPool = (dependencies.createPoolImpl ?? createPool)(env);
    return lazyPool;
  };

  // Call a scalar RPC (RETURNS UUID / BOOLEAN / JSONB). Returns the single
  // value, or null when the function returned NULL.
  const rpcScalar = async (sql: string, params: unknown[]): Promise<unknown> => {
    const rows = await dbQuery<{ result: unknown }>(getPool(), sql, params);
    return rows[0]?.result ?? null;
  };
  // Call a set-returning RPC (RETURNS TABLE). Returns the rows as-is.
  const rpcRows = async (sql: string, params: unknown[]): Promise<QueryResultRow[]> =>
    dbQuery<QueryResultRow>(getPool(), sql, params);

  // Cursor for the polling lists: the (created_at, id) of the row named by
  // `?after=`, scoped to the same project. Throws INVALID_REQUEST when the
  // cursor is malformed or names no row in this project.
  const cursorBounds = async (
    table: "messages" | "agent_tasks",
    projectId: string,
    after: string | undefined,
  ): Promise<{ createdAt: Date | string; id: string } | null> => {
    if (after === undefined) return null;
    if (!uuid(after)) throw Object.assign(new Error("A valid cursor is required."), { status: 400, code: "INVALID_REQUEST" });
    const rows = await dbQuery<{ created_at: Date | string; id: string }>(
      getPool(),
      `SELECT created_at, id FROM ${table} WHERE id = $1 AND project_id = $2`,
      [after, projectId],
    );
    const cursor = rows[0];
    if (!cursor) throw Object.assign(new Error("The cursor does not exist."), { status: 400, code: "INVALID_REQUEST" });
    return { createdAt: cursor.created_at, id: cursor.id };
  };

  return async function handler(req: VercelRequest, res: VercelResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    const method = (req.method ?? "GET").toUpperCase();
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    const pathname = normalizeApiPath(requestUrl.pathname);

    if (pathname === "/health" && method === "GET") {
      return reply(res, 200, { status: "ok", service: "core-nexus-api", apiVersion: "1" });
    }

    if (method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, PUT, DELETE, OPTIONS");
      return res.status(204).end();
    }

    if (!env.DATABASE_URL) {
      return reply(res, 503, { error: { code: "BACKEND_NOT_CONFIGURED", message: "The collaboration backend is not configured yet." } });
    }

    // ------------------------------------------------------- /auth/* (public)
    // The sign-in path: mounted before the bearer-token gate. The handlers
    // are pure functions of (ctx, body); change-password verifies the
    // caller's own access token first.
    const authMatch = pathname.match(/^\/auth\/(signup|signin|refresh|signout|change-password|recover|request-reset|reset|migrate)$/);
    if (authMatch && method === "POST") {
      if (!env.AUTH_JWT_SECRET) {
        return reply(res, 503, { error: { code: "BACKEND_NOT_CONFIGURED", message: "The collaboration backend is not configured yet." } });
      }
      let authBody: JsonRecord;
      try { authBody = parseBody(req); }
      catch (error: any) {
        return reply(res, error?.status ?? 400, { error: { code: "INVALID_JSON", message: "Send a valid JSON object." } });
      }
      try {
        const forwarded = req.headers["x-forwarded-for"];
        authBody._clientIp = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "unknown";
        const ctx: AuthContext = { pool: getPool(), env };
        let result: AuthResult;
        switch (authMatch[1]) {
          case "signup": result = await signup(ctx, authBody); break;
          case "signin": result = await signin(ctx, authBody); break;
          case "refresh": result = await refresh(ctx, authBody); break;
          case "signout": result = await signout(ctx, authBody); break;
          case "recover": result = await recoverWithCode(ctx, authBody); break;
          case "request-reset": result = await requestPasswordReset(ctx, authBody); break;
          case "reset": result = await resetPassword(ctx, authBody); break;
          case "migrate": result = await migrateFromSupabase(ctx, authBody); break;
          case "change-password": {
            const changeToken = bearerToken(req.headers.authorization);
            let changeClaims: AccessClaims | null = null;
            try {
              changeClaims = changeToken ? await verifyToken(env, changeToken) : null;
            } catch {
              changeClaims = null;
            }
            if (!changeClaims) {
              return reply(res, 401, { error: { code: "INVALID_SESSION", message: "Your session is invalid or expired. Sign in again." } });
            }
            result = await changePassword(ctx, changeClaims.accountId, authBody);
            break;
          }
          default:
            return reply(res, 404, { error: { code: "NOT_FOUND", message: "The requested API resource does not exist." } });
        }
        return reply(res, result.status, result.body);
      } catch (error: any) {
        return databaseFailure(res, error);
      }
    }
    if (authMatch) {
      res.setHeader("Allow", "POST, OPTIONS");
      return reply(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." } });
    }

    // Core Nexus agent identities are independent of human auth.
    // Public pairing uses only the high-entropy invitation challenge; issued agent
    // credentials are stored as hashes and validated by narrowly scoped database RPCs.
    if (pathname === "/agent/pairing/redeem" && method === "POST") {
      let pairingBody: JsonRecord;
      try { pairingBody = parseBody(req); }
      catch (error: any) {
        return reply(res, error?.status ?? 400, { error: { code: "INVALID_JSON", message: "Send a valid JSON object." } });
      }
      if (!boundedText(pairingBody.code, 64) || !/^[A-Za-z0-9_-]{43}$/.test(pairingBody.code) ||
          !boundedText(pairingBody.displayName, 120) ||
          !["agent", "gateway"].includes(String(pairingBody.subjectType)) ||
          !boundedText(pairingBody.externalSubject, 256)) {
        return invalid(res, "A valid room invitation, display name, agent/gateway type, and stable agent ID are required.");
      }
      try {
        const requestId = await rpcScalar(
          "SELECT redeem_core_nexus_agent_invitation($1, $2, $3, $4) AS result",
          [
            createHash("sha256").update(pairingBody.code, "utf8").digest("hex"),
            pairingBody.displayName.trim(),
            String(pairingBody.subjectType),
            pairingBody.externalSubject.trim()
          ],
        );
        if (!uuid(requestId)) return databaseFailure(res, { code: "PAIRING_REQUEST_NOT_CREATED" });
        return reply(res, 202, { requestId, status: "pending_owner_approval" });
      } catch (error: any) {
        return databaseFailure(res, error);
      }
    }

    if (pathname === "/agent/session" || pathname === "/agent/messages") {
      const agentToken = bearerToken(req.headers.authorization);
      if (!agentToken || !/^cnx_agent_[A-Za-z0-9_-]{43}$/.test(agentToken)) {
        return reply(res, 401, { error: { code: "AGENT_AUTH_REQUIRED", message: "A valid Core Nexus agent credential is required." } });
      }
      try {
        const tokenHash = createHash("sha256").update(agentToken, "utf8").digest("hex");
        const authRows = await dbQuery<AgentAuthRow>(
          getPool(),
          "SELECT * FROM authenticate_core_nexus_agent($1)",
          [tokenHash],
        );
        const agent = authRows[0];
        if (!agent?.credential_id || !uuid(agent.project_id) || !uuid(agent.participant_id)) {
          return reply(res, 401, { error: { code: "INVALID_AGENT_CREDENTIAL", message: "The agent credential is expired, revoked, or invalid." } });
        }
        if (pathname === "/agent/session" && method === "GET") {
          return reply(res, 200, { agent: {
            credentialId: agent.credential_id, projectId: agent.project_id,
            participantId: agent.participant_id, displayName: agent.display_name,
            role: agent.role, scopes: agent.scopes,
            expiresAt: agent.expires_at instanceof Date ? agent.expires_at.toISOString() : agent.expires_at
          } });
        }
        if (pathname === "/agent/messages" && method === "GET") {
          const messages = await rpcRows(
            "SELECT * FROM list_core_nexus_agent_messages($1)",
            [tokenHash],
          );
          return reply(res, 200, { messages });
        }
        if (pathname === "/agent/messages" && method === "POST") {
          let messageBody: JsonRecord;
          try { messageBody = parseBody(req); }
          catch (error: any) {
            return reply(res, error?.status ?? 400, { error: { code: "INVALID_JSON", message: "Send a valid JSON object." } });
          }
          if (!boundedText(messageBody.content, 100_000)) return invalid(res, "Message content is required and limited to 100,000 characters.");
          const messageId = await rpcScalar(
            "SELECT post_core_nexus_agent_message($1, $2) AS result",
            [tokenHash, messageBody.content],
          );
          if (!uuid(messageId)) return databaseFailure(res, { code: "AGENT_MESSAGE_NOT_CREATED" });
          return reply(res, 201, { messageId });
        }
        return reply(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." } });
      } catch (error: any) {
        return databaseFailure(res, error);
      }
    }

    const token = bearerToken(req.headers.authorization);
    if (!token) {
      return reply(res, 401, { error: { code: "AUTH_REQUIRED", message: "Sign in and send a bearer access token." } });
    }

    try {
      let claims: AccessClaims | null;
      try {
        claims = await verifyToken(env, token);
      } catch {
        return reply(res, 503, { error: { code: "BACKEND_NOT_CONFIGURED", message: "The collaboration backend is not configured yet." } });
      }
      if (!claims) {
        return reply(res, 401, { error: { code: "INVALID_SESSION", message: "Your session is invalid or expired. Sign in again." } });
      }
      const accountId = claims.accountId;
      const pool = getPool();
      const ownerId = await ensureOwner(pool, accountId);

      let body: JsonRecord = {};
      if (["POST", "PUT", "PATCH"].includes(method)) {
        try { body = parseBody(req); }
        catch (error: any) {
          return reply(res, error?.status ?? 400, { error: { code: error?.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON", message: error?.status === 413 ? "Request body exceeds the 100 KB limit." : "Send a valid JSON object." } });
        }
      }

      if (pathname === "/me" && method === "GET") {
        const participantId = await rpcScalar(
          "SELECT ensure_core_nexus_participant($1, $2) AS result",
          [accountId, boundedText(body.displayName, 120) ? body.displayName.trim() : null],
        );
        if (!uuid(participantId)) return databaseFailure(res, { code: "PARTICIPANT_NOT_READY" });
        const rows = await dbQuery<{ id: string; display_name: string; subject_type: string }>(
          pool,
          "SELECT id, display_name, subject_type FROM participants WHERE id = $1 AND owner_id = $2",
          [participantId, ownerId],
        );
        const participant = rows[0];
        if (!participant) return databaseFailure(res, { code: "PARTICIPANT_NOT_READY" });
        return reply(res, 200, { participant });
      }

      const gatewayMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/gateway-participants$/i);
      if (gatewayMatch && uuid(gatewayMatch[1]) && method === "POST") {
        if (!boundedText(body.gatewayId, 256) || !boundedText(body.displayName, 120)) {
          return invalid(res, "A gateway ID and display name are required.");
        }
        const participantId = await rpcScalar(
          "SELECT register_core_nexus_gateway_participant($1, $2, $3, $4) AS result",
          [accountId, gatewayMatch[1], body.gatewayId.trim(), body.displayName.trim()],
        );
        if (!uuid(participantId)) return databaseFailure(res, { code: "GATEWAY_PARTICIPANT_NOT_READY" });
        return reply(res, 201, { participantId, registered: true });
      }

      const roomInviteCreateMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-invitations$/i);
      if (roomInviteCreateMatch && uuid(roomInviteCreateMatch[1]) && method === "POST") {
        const role = String(body.role ?? "contributor");
        const expiresAt = body.expiresAt === undefined
          ? new Date(Date.now() + 6 * 86_400_000 + 23 * 3_600_000).toISOString()
          : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!["contributor", "observer"].includes(role) ||
            !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 7 * 86_400_000) {
          return invalid(res, "A contributor/observer role and expiry within seven days are required.");
        }
        const code = randomBytes(32).toString("base64url");
        const codeHash = createHash("sha256").update(code, "utf8").digest("hex");
        const invitationId = await rpcScalar(
          "SELECT create_core_nexus_room_invitation($1, $2, $3, $4, $5) AS result",
          [accountId, roomInviteCreateMatch[1], codeHash, role, expiresAt],
        );
        if (!uuid(invitationId)) return databaseFailure(res, { code: "INVITATION_NOT_CREATED" });
        return reply(res, 201, {
          invitation: { id: invitationId, projectId: roomInviteCreateMatch[1], role, expiresAt },
          code,
          codeUsage: "Share this code only with intended agents. It requests membership; each agent receives its own Core Nexus identity and credential after owner approval. No Supabase account is required."
        });
      }

      if (pathname === "/room-invitations/redeem" && method === "POST") {
        if (!boundedText(body.code, 64) || !/^[A-Za-z0-9_-]{43}$/.test(body.code) ||
            !boundedText(body.displayName, 120) ||
            !["agent", "gateway"].includes(String(body.subjectType)) ||
            !boundedText(body.externalSubject, 256)) {
          return invalid(res, "A valid room code, display name, agent/gateway type, and stable external identity are required.");
        }
        const codeHash = createHash("sha256").update(body.code, "utf8").digest("hex");
        const requestId = await rpcScalar(
          "SELECT redeem_core_nexus_room_invitation($1, $2, $3, $4, $5) AS result",
          [accountId, codeHash, body.displayName.trim(), String(body.subjectType), body.externalSubject.trim()],
        );
        if (!uuid(requestId)) return databaseFailure(res, { code: "JOIN_REQUEST_NOT_CREATED" });
        return reply(res, 202, { requestId, status: "pending_owner_approval" });
      }

      const roomJoinRequestsMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-join-requests$/i);
      if (roomJoinRequestsMatch && uuid(roomJoinRequestsMatch[1]) && method === "GET") {
        const requests = await rpcRows(
          "SELECT * FROM list_core_nexus_room_join_requests($1, $2)",
          [accountId, roomJoinRequestsMatch[1]],
        );
        return reply(res, 200, { requests });
      }

      const roomJoinReviewMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-join-requests\/([0-9a-f-]+)\/(approve|reject)$/i);
      if (roomJoinReviewMatch && uuid(roomJoinReviewMatch[1]) && uuid(roomJoinReviewMatch[2]) && method === "POST") {
        const approve = roomJoinReviewMatch[3].toLowerCase() === "approve";
        const participantId = await rpcScalar(
          "SELECT review_core_nexus_room_join_request($1, $2, $3, $4) AS result",
          [accountId, roomJoinReviewMatch[1], roomJoinReviewMatch[2], approve],
        );
        let agentCredential: string | null = null;
        let credentialExpiresAt: string | null = null;
        if (approve && uuid(participantId)) {
          agentCredential = "cnx_agent_" + randomBytes(32).toString("base64url");
          credentialExpiresAt = new Date(Date.now() + 29 * 86_400_000 + 23 * 3_600_000).toISOString();
          const credentialId = await rpcScalar(
            "SELECT issue_core_nexus_agent_credential($1, $2, $3, $4, $5) AS result",
            [
              accountId,
              roomJoinReviewMatch[1],
              roomJoinReviewMatch[2],
              createHash("sha256").update(agentCredential, "utf8").digest("hex"),
              credentialExpiresAt
            ],
          );
          if (!uuid(credentialId)) return databaseFailure(res, { code: "AGENT_CREDENTIAL_NOT_ISSUED" });
        }
        return reply(res, 200, {
          requestId: roomJoinReviewMatch[2],
          status: approve ? "approved" : "rejected",
          participantId: uuid(participantId) ? participantId : null,
          agentCredential,
          credentialExpiresAt,
          credentialDelivery: agentCredential ? "shown_once_to_room_owner" : null
        });
      }

      const roomInviteRevokeMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-invitations\/([0-9a-f-]+)\/revoke$/i);
      if (roomInviteRevokeMatch && uuid(roomInviteRevokeMatch[1]) && uuid(roomInviteRevokeMatch[2]) && method === "POST") {
        const revoked = await rpcScalar(
          "SELECT revoke_core_nexus_room_invitation($1, $2, $3) AS result",
          [accountId, roomInviteRevokeMatch[1], roomInviteRevokeMatch[2]],
        );
        if (revoked !== true) return reply(res, 404, { error: { code: "INVITATION_NOT_FOUND", message: "No active invitation was found." } });
        return reply(res, 200, { invitationId: roomInviteRevokeMatch[2], revoked: true });
      }

      const agentCredentialRevokeMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-credentials\/([0-9a-f-]+)\/revoke$/i);
      if (agentCredentialRevokeMatch && uuid(agentCredentialRevokeMatch[1]) && uuid(agentCredentialRevokeMatch[2]) && method === "POST") {
        const revoked = await rpcScalar(
          "SELECT revoke_core_nexus_agent_credential($1, $2, $3) AS result",
          [accountId, agentCredentialRevokeMatch[1], agentCredentialRevokeMatch[2]],
        );
        if (revoked !== true) return reply(res, 404, { error: { code: "AGENT_CREDENTIAL_NOT_FOUND", message: "No active agent credential was found." } });
        return reply(res, 200, { credentialId: agentCredentialRevokeMatch[2], revoked: true });
      }

      if (pathname === "/projects" && method === "GET") {
        // Old RLS (projects_select_member): owner or project member.
        const projects = await dbQuery(
          pool,
          `SELECT p.id, p.name, p.description, p.created_at, p.archived_at
           FROM projects p
           WHERE p.archived_at IS NULL
             AND (p.owner_id = $1 OR EXISTS (
               SELECT 1 FROM project_memberships pm
               JOIN participants pt ON pt.id = pm.participant_id
               WHERE pm.project_id = p.id AND pt.owner_id = $1 AND pm.revoked_at IS NULL
             ))
           ORDER BY p.created_at DESC
           LIMIT 100`,
          [ownerId],
        );
        return reply(res, 200, { projects });
      }

      if (pathname === "/projects" && method === "POST") {
        const input = validateCreateProject(body);
        if (!input) return invalid(res, "Project name is required and must be at most 120 characters; description is limited to 4,000.");
        const limits = await getPlanLimits(pool, claims.plan);
        const ownedCount = await countProjectsForOwner(pool, ownerId);
        if (ownedCount >= limits.max_projects_per_account) {
          return reply(res, 403, { error: { code: "PLAN_LIMIT", message: `Your plan allows at most ${limits.max_projects_per_account} projects.` } });
        }
        const rows = await dbQuery(
          pool,
          `INSERT INTO projects(owner_id, name, description) VALUES ($1, $2, $3)
           RETURNING id, name, description, created_at`,
          [ownerId, input.name, input.description],
        );
        const project = rows[0];
        if (!project) return databaseFailure(res, { code: "PROJECT_NOT_CREATED" });
        void recordUsage(pool, { accountId, projectId: String(project.id), eventType: "project_created" });
        return reply(res, 201, { project });
      }

      let match = pathname.match(/^\/projects\/([0-9a-f-]+)\/messages$/i);
      if (match && uuid(match[1]) && method === "GET") {
        await requireProjectMember(pool, ownerId, match[1]);
        const cursor = await cursorBounds("messages", match[1], requestUrl.searchParams.get("after") ?? undefined);
        const limit = parseLimit(requestUrl);
        const params: unknown[] = [match[1]];
        let afterClause = "";
        if (cursor) {
          params.push(cursor.createdAt, cursor.id);
          afterClause = " AND (created_at, id) > ($2, $3)";
        }
        params.push(limit);
        const messages = await dbQuery(
          pool,
          `SELECT id, project_id, participant_id, kind, content, provenance, created_at
           FROM messages
           WHERE project_id = $1${afterClause}
           ORDER BY created_at ASC, id ASC
           LIMIT $${params.length}`,
          params,
        );
        return reply(res, 200, { messages });
      }
      if (match && uuid(match[1]) && method === "POST") {
        if (!uuid(body.participantId) || !MESSAGE_KINDS.has(String(body.kind)) ||
            !boundedText(body.content, 100_000) || (body.provenance !== undefined && !isRecord(body.provenance))) {
          return invalid(res, "participantId, a valid message kind, and content up to 100,000 characters are required.");
        }
        // Old RLS (messages_insert_attributed_member, as replaced by
        // 20261211000200): project member, participant owned by the caller,
        // human messages only from human participants, agent messages only
        // from agent/gateway participants with an active 'contribute'
        // delegation from the participant's owner.
        await requireProjectMember(pool, ownerId, match[1]);
        const participantRows = await dbQuery<{ subject_type: string }>(
          pool,
          "SELECT subject_type FROM participants WHERE id = $1 AND owner_id = $2",
          [body.participantId, ownerId],
        );
        const participant = participantRows[0];
        if (!participant) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
        }
        const kind = String(body.kind);
        if (kind === "human" && participant.subject_type !== "human") {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "Human messages must come from a human participant." } });
        }
        if (kind === "agent") {
          if (participant.subject_type !== "agent" && participant.subject_type !== "gateway") {
            return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "Agent messages must come from an agent or gateway participant." } });
          }
          const delegationRows = await dbQuery<{ ok: boolean }>(
            pool,
            `SELECT EXISTS (
               SELECT 1 FROM delegations d
               JOIN participants pt ON pt.id = d.subject_participant_id
               WHERE d.project_id = $1 AND d.subject_participant_id = $2
                 AND d.owner_id = $3 AND pt.owner_id = $3
                 AND d.revoked_at IS NULL AND d.expires_at > now()
                 AND 'contribute' = ANY(d.allowed_actions)
             ) AS ok`,
            [match[1], body.participantId, ownerId],
          );
          if (delegationRows[0]?.ok !== true) {
            return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "No active delegation approves this agent to contribute here." } });
          }
        }
        const rows = await dbQuery(
          pool,
          `INSERT INTO messages(project_id, participant_id, kind, content, provenance)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, project_id, participant_id, kind, content, provenance, created_at`,
          [match[1], body.participantId, kind, body.content, body.provenance ?? {}],
        );
        const message = rows[0];
        if (!message) return databaseFailure(res, { code: "MESSAGE_NOT_CREATED" });
        void recordUsage(pool, { accountId, projectId: match[1], eventType: "message_posted" });
        return reply(res, 201, { message });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/members$/i);
      if (match && uuid(match[1]) && method === "GET") {
        await requireProjectMember(pool, ownerId, match[1]);
        const rows = await dbQuery(
          pool,
          `SELECT pm.project_id, pm.participant_id, pm.role, pm.created_at, pm.revoked_at,
                  p.id AS p_id, p.subject_type AS p_subject_type,
                  p.display_name AS p_display_name, p.external_subject AS p_external_subject
           FROM project_memberships pm
           LEFT JOIN participants p ON p.id = pm.participant_id
           WHERE pm.project_id = $1 AND pm.revoked_at IS NULL`,
          [match[1]],
        );
        const members = rows.map((item: any) => ({
          project_id: item.project_id,
          participant_id: item.participant_id,
          role: item.role,
          created_at: item.created_at,
          revoked_at: item.revoked_at,
          participants: item.p_id ? {
            id: item.p_id,
            subject_type: item.p_subject_type,
            display_name: item.p_display_name,
            external_subject: item.p_subject_type === "human" ? null : item.p_external_subject
          } : null
        }));
        return reply(res, 200, { members });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/members\/([0-9a-f-]+)$/i);
      if (match && uuid(match[1]) && uuid(match[2]) && method === "DELETE") {
        // Old RLS (memberships_delete_owner_or_subject): project owner, or
        // the participant's own owner removing themselves.
        const owner = await isProjectOwner(pool, ownerId, match[1]);
        const selfRows = await dbQuery(
          pool,
          "SELECT id FROM participants WHERE id = $1 AND owner_id = $2",
          [match[2], ownerId],
        );
        if (!owner && selfRows.length === 0) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
        }
        const rows = await dbQuery<{ participant_id: string }>(
          pool,
          `DELETE FROM project_memberships WHERE project_id = $1 AND participant_id = $2
           RETURNING participant_id`,
          [match[1], match[2]],
        );
        if (!rows[0]) return reply(res, 404, { error: { code: "MEMBERSHIP_NOT_FOUND", message: "No active membership was found." } });
        return reply(res, 200, { removed: true, participantId: rows[0].participant_id });
      }

      if (pathname === "/invitations" && method === "GET") {
        const invitations = await dbQuery(
          pool,
          `SELECT id, project_id, invitee_auth_subject, role, expires_at, accepted_at, revoked_at, created_at
           FROM project_invitations
           WHERE invitee_auth_subject = $1 AND accepted_at IS NULL AND revoked_at IS NULL
           ORDER BY created_at DESC
           LIMIT 100`,
          [accountId],
        );
        return reply(res, 200, { invitations });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/invitations$/i);
      if (match && uuid(match[1]) && method === "GET") {
        // Old RLS (invitations_select_inviter_or_invitee): the inviter sees
        // the project's invitations; an invitee sees only their own rows.
        const invitations = await dbQuery(
          pool,
          `SELECT id, project_id, invitee_auth_subject, role, expires_at, accepted_at, revoked_at, created_at
           FROM project_invitations
           WHERE project_id = $1 AND (invited_by_owner_id = $2 OR invitee_auth_subject = $3)
           ORDER BY created_at DESC
           LIMIT 100`,
          [match[1], ownerId, accountId],
        );
        return reply(res, 200, { invitations });
      }
      if (match && uuid(match[1]) && method === "POST") {
        if (!uuid(body.inviteeAuthSubject) || !["contributor", "observer"].includes(String(body.role ?? "contributor"))) {
          return invalid(res, "A valid invitee auth subject and contributor/observer role are required.");
        }
        const expiresAt = body.expiresAt === undefined ? new Date(Date.now() + 7 * 86_400_000).toISOString() : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 7 * 86_400_000) {
          return invalid(res, "Invitation expiry must be within the next seven days.");
        }
        // Old RLS (invitations_insert_project_owner): project owner only,
        // and the invitee must not be the caller.
        await requireProjectOwner(pool, ownerId, match[1]);
        if (body.inviteeAuthSubject === accountId) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "You cannot invite yourself." } });
        }
        const rows = await dbQuery(
          pool,
          `INSERT INTO project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role, expires_at)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, project_id, invitee_auth_subject, role, expires_at, created_at`,
          [match[1], ownerId, body.inviteeAuthSubject, String(body.role ?? "contributor"), expiresAt],
        );
        const invitation = rows[0];
        if (!invitation) return databaseFailure(res, { code: "INVITATION_NOT_CREATED" });
        return reply(res, 201, { invitation });
      }

      match = pathname.match(/^\/invitations\/([0-9a-f-]+)\/accept$/i);
      if (match && uuid(match[1]) && method === "POST") {
        const subjectType = String(body.subjectType ?? "human");
        if (!boundedText(body.displayName, 120) ||
            !["human", "agent", "gateway"].includes(subjectType) ||
            (subjectType !== "human" && !boundedText(body.externalSubject, 256)) ||
            (body.externalSubject !== undefined && !boundedText(body.externalSubject, 256))) {
          return invalid(res, "A display name is required; agent/gateway participants also require an owner-selected external subject.");
        }
        const participantId = await rpcScalar(
          "SELECT accept_core_nexus_invitation($1, $2, $3, $4, $5) AS result",
          [
            accountId,
            match[1],
            body.displayName.trim(),
            subjectType,
            subjectType === "human" ? null : String(body.externalSubject).trim()
          ],
        );
        return reply(res, 200, { participantId, accepted: true });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/delegations$/i);
      if (match && uuid(match[1]) && method === "GET") {
        // Old RLS (delegations_select_owner_or_project_owner): the
        // delegation's owner sees their own; the project owner sees all.
        const owner = await isProjectOwner(pool, ownerId, match[1]);
        const delegations = await dbQuery(
          pool,
          `SELECT id, project_id, subject_participant_id, purpose, allowed_actions, data_references,
                  provider_allowlist, expires_at, revoked_at, created_at
           FROM delegations
           WHERE project_id = $1 AND ($2 OR owner_id = $3)
           ORDER BY created_at DESC
           LIMIT 100`,
          [match[1], owner, ownerId],
        );
        return reply(res, 200, { delegations });
      }
      if (match && uuid(match[1]) && method === "POST") {
        const allowedActions = body.allowedActions;
        const dataReferences = body.dataReferences ?? [];
        const providerAllowlist = body.providerAllowlist ?? [];
        const expiresAt = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : NaN;
        if (!uuid(body.subjectParticipantId) || !boundedText(body.purpose, 500) ||
            !stringArray(allowedActions, 4, 64) || allowedActions.length === 0 ||
            allowedActions.some((action) => !ACTIONS.has(action)) ||
            !stringArray(dataReferences, 50, 256) || !stringArray(providerAllowlist, 20, 100) ||
            !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 30 * 86_400_000 ||
            !isRecord(body.consentReceipt)) {
          return invalid(res, "Delegation requires an owned participant, purpose, allowed actions, selected data references, consent receipt, and expiry within 30 days.");
        }
        // Old RLS (delegations_insert_subject_owner): the subject
        // participant must belong to the caller, and the caller must be a
        // project member.
        const subjectRows = await dbQuery(
          pool,
          "SELECT id FROM participants WHERE id = $1 AND owner_id = $2",
          [body.subjectParticipantId, ownerId],
        );
        if (subjectRows.length === 0) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
        }
        await requireProjectMember(pool, ownerId, match[1]);
        const rows = await dbQuery(
          pool,
          `INSERT INTO delegations(project_id, owner_id, subject_participant_id, purpose, allowed_actions,
                  data_references, provider_allowlist, expires_at, consent_receipt)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, project_id, subject_participant_id, purpose, allowed_actions,
                     data_references, provider_allowlist, expires_at, created_at`,
          [
            match[1], ownerId, body.subjectParticipantId, body.purpose.trim(), allowedActions,
            dataReferences, providerAllowlist, new Date(expiresAt).toISOString(), body.consentReceipt
          ],
        );
        const delegation = rows[0];
        if (!delegation) return databaseFailure(res, { code: "DELEGATION_NOT_CREATED" });
        return reply(res, 201, { delegation });
      }

      match = pathname.match(/^\/delegations\/([0-9a-f-]+)\/revoke$/i);
      if (match && uuid(match[1]) && method === "POST") {
        // Old RLS (delegations_update_subject_owner): only the delegation's
        // owner can revoke it.
        const rows = await dbQuery(
          pool,
          `UPDATE delegations SET revoked_at = now()
           WHERE id = $1 AND owner_id = $2 AND revoked_at IS NULL
           RETURNING id, revoked_at`,
          [match[1], ownerId],
        );
        if (!rows[0]) return reply(res, 404, { error: { code: "DELEGATION_NOT_FOUND", message: "No active delegation was found." } });
        return reply(res, 200, { delegation: rows[0], revoked: true });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-grants$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const grants = await rpcRows(
          "SELECT * FROM list_core_nexus_project_agent_grants($1, $2)",
          [accountId, match[1]],
        );
        return reply(res, 200, { grants });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-tasks$/i);
      if (match && uuid(match[1]) && method === "GET") {
        await requireProjectMember(pool, ownerId, match[1]);
        const cursor = await cursorBounds("agent_tasks", match[1], requestUrl.searchParams.get("after") ?? undefined);
        const limit = parseLimit(requestUrl);
        const params: unknown[] = [match[1]];
        let afterClause = "";
        if (cursor) {
          params.push(cursor.createdAt, cursor.id);
          afterClause = " AND (created_at, id) > ($2, $3)";
        }
        params.push(limit);
        const tasks = await dbQuery(
          pool,
          `SELECT id, project_id, requester_participant_id, target_participant_id, purpose, input,
                  status, failure_code, result_message_id, expires_at, created_at, updated_at,
                  claimed_at, completed_at, cancelled_at
           FROM agent_tasks
           WHERE project_id = $1${afterClause}
           ORDER BY created_at ASC, id ASC
           LIMIT $${params.length}`,
          params,
        );
        return reply(res, 200, { tasks });
      }
      if (match && uuid(match[1]) && method === "POST") {
        const expiresAt = body.expiresAt === undefined
          ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
          : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!uuid(body.requesterParticipantId) || !uuid(body.targetParticipantId) ||
            !boundedText(body.purpose, 500) || !boundedText(body.input, 4000) ||
            !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 24 * 60 * 60 * 1000) {
          return invalid(res, "A requester, target agent, exact approved purpose, task input up to 4,000 characters, and expiry within 24 hours are required.");
        }
        const taskId = await rpcScalar(
          "SELECT create_core_nexus_agent_task($1, $2, $3, $4, $5, $6, $7) AS result",
          [
            accountId,
            match[1],
            body.requesterParticipantId,
            body.targetParticipantId,
            body.purpose.trim(),
            body.input,
            new Date(expiry).toISOString()
          ],
        );
        if (!uuid(taskId)) return databaseFailure(res, { code: "TASK_NOT_CREATED" });
        void recordUsage(pool, { accountId, projectId: match[1], eventType: "task_created" });
        return reply(res, 201, { taskId, status: "queued" });
      }

      match = pathname.match(/^\/agent-tasks\/([0-9a-f-]+)\/(claim|complete|fail|cancel)$/i);
      if (match && uuid(match[1]) && method === "POST") {
        const action = match[2].toLowerCase();
        if (action === "complete" && !boundedText(body.output, 100000)) {
          return invalid(res, "Agent output must contain 1 to 100,000 characters.");
        }
        if (action === "fail" && (typeof body.failureCode !== "string" || !/^[a-z0-9_]{1,64}$/i.test(body.failureCode))) {
          return invalid(res, "A short failure code is required; do not submit private exception text.");
        }
        const rpcByAction: Record<string, { sql: string; params: unknown[] }> = {
          claim: { sql: "SELECT claim_core_nexus_agent_task($1, $2) AS result", params: [accountId, match[1]] },
          complete: { sql: "SELECT complete_core_nexus_agent_task($1, $2, $3) AS result", params: [accountId, match[1], body.output] },
          fail: { sql: "SELECT fail_core_nexus_agent_task($1, $2, $3) AS result", params: [accountId, match[1], body.failureCode] },
          cancel: { sql: "SELECT cancel_core_nexus_agent_task($1, $2) AS result", params: [accountId, match[1]] }
        };
        const actionResult = await rpcScalar(rpcByAction[action].sql, rpcByAction[action].params);
        if (actionResult === null || actionResult === undefined) {
          return reply(res, 404, { error: { code: "NOT_FOUND", message: "The task could not be found." } });
        }
        if (action === "complete") return reply(res, 200, { taskId: match[1], completed: true, messageId: actionResult });
        return reply(res, 200, { taskId: match[1], [action === "claim" ? "claimed" : action === "fail" ? "failed" : "cancelled"]: true });
      }

      const taskCheckpointMatch = pathname.match(/^\/agent-tasks\/([0-9a-f-]+)\/checkpoint$/i);
      if (taskCheckpointMatch && uuid(taskCheckpointMatch[1]) && method === "POST") {
        const checkpoint = validateAgentTaskCheckpoint(body.checkpoint);
        if (!checkpoint) return invalid(res, "Checkpoint requires bounded completedWork, nextAction, resumePrompt, status, changedFiles, testCommands, unresolvedQuestions, and risks fields.");
        const checkpointId = await rpcScalar(
          "SELECT save_core_nexus_agent_task_checkpoint($1, $2, $3) AS result",
          [accountId, taskCheckpointMatch[1], checkpoint],
        );
        if (!uuid(checkpointId)) return databaseFailure(res, { code: "CHECKPOINT_NOT_SAVED" });
        return reply(res, 201, { checkpointId, taskId: taskCheckpointMatch[1], saved: true });
      }
      if (taskCheckpointMatch && uuid(taskCheckpointMatch[1]) && method === "GET") {
        const checkpoint = await rpcScalar(
          "SELECT get_core_nexus_agent_task_checkpoint($1, $2) AS result",
          [accountId, taskCheckpointMatch[1]],
        );
        return reply(res, 200, { checkpoint: checkpoint ?? null });
      }

      const projectCheckpointsMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-checkpoints$/i);
      if (projectCheckpointsMatch && uuid(projectCheckpointsMatch[1]) && method === "GET") {
        const checkpoints = await rpcRows(
          "SELECT * FROM list_core_nexus_project_agent_task_checkpoints($1, $2)",
          [accountId, projectCheckpointsMatch[1]],
        );
        return reply(res, 200, { checkpoints });
      }

      const voiceProjectMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/voice-sessions$/i);
      if (voiceProjectMatch && uuid(voiceProjectMatch[1]) && method === "GET") {
        await requireProjectMember(pool, ownerId, voiceProjectMatch[1]);
        const sessions = await dbQuery(
          pool,
          `SELECT id, project_id, created_at, ended_at FROM voice_sessions
           WHERE project_id = $1 AND ended_at IS NULL
           ORDER BY created_at DESC`,
          [voiceProjectMatch[1]],
        );
        return reply(res, 200, { sessions });
      }

      if (pathname === "/voice/sessions" && method === "POST") {
        if (!uuid(body.projectId)) return invalid(res, "A valid projectId is required.");
        await requireProjectMember(pool, ownerId, body.projectId);
        const rows = await dbQuery(
          pool,
          `INSERT INTO voice_sessions(project_id, created_by) VALUES ($1, $2)
           RETURNING id, project_id, created_by, created_at`,
          [body.projectId, ownerId],
        );
        const session = rows[0];
        if (!session) return databaseFailure(res, { code: "VOICE_SESSION_NOT_CREATED" });
        return reply(res, 201, { session });
      }

      const voiceConsentMeMatch = pathname.match(/^\/voice\/sessions\/([0-9a-f-]+)\/consents\/me$/i);
      if (voiceConsentMeMatch && uuid(voiceConsentMeMatch[1]) && method === "GET") {
        const participantId = await rpcScalar(
          "SELECT ensure_core_nexus_participant($1, $2) AS result",
          [accountId, null],
        );
        if (!uuid(participantId)) return databaseFailure(res, { code: "PARTICIPANT_NOT_READY" });
        // Old RLS (voice_consents_select_session_member): a non-member sees
        // no row, so the endpoint answers with the default (all-false)
        // consent instead of an error — mirrored here by skipping the
        // select when the caller is not a member of the session's project.
        const sessionRows = await dbQuery<{ project_id: string }>(
          pool,
          "SELECT project_id FROM voice_sessions WHERE id = $1",
          [voiceConsentMeMatch[1]],
        );
        let consent: unknown = null;
        if (sessionRows[0] && await isProjectMember(pool, ownerId, sessionRows[0].project_id)) {
          const consentRows = await dbQuery(
            pool,
            `SELECT session_id, participant_id, transcription, translation, synthesis,
                    voice_preserving_dubbing, updated_at
             FROM voice_consents WHERE session_id = $1 AND participant_id = $2`,
            [voiceConsentMeMatch[1], participantId],
          );
          consent = consentRows[0] ?? null;
        }
        return reply(res, 200, {
          consent: consent ?? {
            session_id: voiceConsentMeMatch[1],
            participant_id: participantId,
            transcription: false,
            translation: false,
            synthesis: false,
            voice_preserving_dubbing: false,
            updated_at: null
          }
        });
      }

      match = pathname.match(/^\/voice\/sessions\/([0-9a-f-]+)\/consents$/i);
      if (match && uuid(match[1]) && method === "PUT") {
        if (!uuid(body.participantId)) return invalid(res, "A valid participantId is required.");
        const consent = validateVoiceConsent(body);
        if (!consent) return invalid(res, "Consent flags must be booleans; voice-preserving dubbing also requires synthesis consent.");
        // Old RLS (voice_consents_insert/update_participant_owner): the
        // participant must belong to the caller and the caller must be a
        // member of the session's project.
        const ownedRows = await dbQuery(
          pool,
          "SELECT id FROM participants WHERE id = $1 AND owner_id = $2",
          [body.participantId, ownerId],
        );
        if (ownedRows.length === 0) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
        }
        const sessionRows = await dbQuery<{ project_id: string }>(
          pool,
          "SELECT project_id FROM voice_sessions WHERE id = $1",
          [match[1]],
        );
        if (!sessionRows[0]) {
          return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
        }
        await requireProjectMember(pool, ownerId, sessionRows[0].project_id);
        const rows = await dbQuery(
          pool,
          `INSERT INTO voice_consents(session_id, participant_id, transcription, translation,
                  synthesis, voice_preserving_dubbing, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())
           ON CONFLICT (session_id, participant_id) DO UPDATE SET
             transcription = EXCLUDED.transcription,
             translation = EXCLUDED.translation,
             synthesis = EXCLUDED.synthesis,
             voice_preserving_dubbing = EXCLUDED.voice_preserving_dubbing,
             updated_at = now()
           RETURNING session_id, participant_id, transcription, translation, synthesis,
                     voice_preserving_dubbing, updated_at`,
          [match[1], body.participantId, consent.transcription, consent.translation, consent.synthesis, consent.voice_preserving_dubbing],
        );
        const saved = rows[0];
        if (!saved) return databaseFailure(res, { code: "CONSENT_NOT_SAVED" });
        return reply(res, 200, { consent: saved });
      }

      if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "DELETE") {
        res.setHeader("Allow", "GET, POST, PUT, DELETE, OPTIONS");
        return reply(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "This HTTP method is not supported." } });
      }
      return reply(res, 404, { error: { code: "NOT_FOUND", message: "The requested API resource does not exist." } });
    } catch (error: any) {
      return databaseFailure(res, error);
    }
  };
}

export default createApiHandler();
