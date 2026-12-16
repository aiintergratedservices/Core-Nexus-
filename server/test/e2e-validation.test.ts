/**
 * End-to-end validation suite for the complete Core Nexus experience.
 *
 * What this file proves (offline, no live deployment, no network):
 * the hosted API handler wires the whole first-room journey together —
 * registration bootstrap -> owner account -> first project (the room) ->
 * invitations -> agent join with an owner-approved credential -> attributed
 * messaging -> task lifecycle (create/claim/complete, plus fail/cancel) ->
 * peer critique -> synthesis -> human approval -> permission/isolation
 * checks (a second owner cannot access the first owner's data).
 *
 * How: the handler under test is driven through `createApiHandler` with an
 * in-memory fake Supabase client that enforces the same ownership rules
 * the real database enforces (per-owner row scoping, hashed invitation
 * codes / agent credentials, task state transitions). It proves handler
 * wiring and authorization fail-closed behaviour. It does NOT prove live
 * Supabase RLS, Realtime, or a deployed Vercel backend — those are proven
 * only by the live runner (`scripts/e2e/run-live-e2e.mjs`) once a
 * deployment exists. See `docs/E2E-VALIDATION-RUNBOOK.md`.
 *
 * Honest gaps this suite documents rather than hides:
 * - There is no separate "room" entity: a project IS the room
 *   (`/projects/{id}/messages` is the room transcript).
 * - There is no dedicated critique/synthesis endpoint. Peer critique and
 *   coordinator synthesis happen as attributed room messages (agent
 *   messages with `provenance.kind` of `critique` / `synthesis`, and a
 *   human approval message). The live peer-critique/synthesis feature
 *   across real provider outputs is still unfinished (the Android demo
 *   panel uses deterministic fake agents).
 * - Task claim/complete/fail/cancel are owner-mediated: they require the
 *   target agent owner's Supabase JWT, not the agent credential. The
 *   agent credential only reads/posts room messages and validates its
 *   session. The runbook records this explicitly.
 * - Registration (Supabase Auth sign-up) has no API endpoint in this
 *   handler; the live runbook covers it as a Donny-only step in the app.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApiHandler } from "../src/api.js";

// ---------------------------------------------------------------------------
// Small harness helpers (same shape as server/test/api.test.ts)
// ---------------------------------------------------------------------------

function responseRecorder() {
  const state = { status: 200, headers: {} as Record<string, string>, body: undefined as unknown, ended: false };
  const res = {
    setHeader(name: string, value: string) { state.headers[name] = value; return this; },
    status(code: number) { state.status = code; return this; },
    json(value: unknown) { state.body = value; return this; },
    end() { state.ended = true; return this; }
  };
  return { state, res: res as any };
}

function request(method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  return { method, url, headers, body } as any;
}

async function call(handler: any, method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  const { state, res } = responseRecorder();
  await handler(request(method, url, headers, body), res);
  return state;
}

// ---------------------------------------------------------------------------
// In-memory fake Supabase: per-owner row scoping, hashed codes/credentials,
// task state machine. Mirrors the real migrations' rules closely enough to
// catch handler wiring and authorization mistakes; it is NOT the database.
// ---------------------------------------------------------------------------

type Row = Record<string, any>;

let uuidSeq = 0;
function fakeUuid(): string {
  uuidSeq += 1;
  return `00000000-0000-4000-8000-${String(uuidSeq).padStart(12, "0")}`;
}

const OWNER_A_JWT = "owner-a-jwt";
const OWNER_B_JWT = "owner-b-jwt";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

class FakeDb {
  projects = new Map<string, Row>();
  participants = new Map<string, Row>();
  memberships: Row[] = [];
  messages: Row[] = [];
  invitations = new Map<string, Row>();
  joinRequests = new Map<string, Row>();
  credentials = new Map<string, Row>();
  tasks = new Map<string, Row>();
  checkpoints = new Map<string, Row>();
  ownersByUser = new Map<string, string>();

  ownerIdFor(userId: string): string {
    let owner = this.ownersByUser.get(userId);
    if (!owner) {
      owner = fakeUuid();
      this.ownersByUser.set(userId, owner);
    }
    return owner;
  }

  participantFor(ownerId: string, subjectType: string, externalSubject: string, displayName: string): Row {
    for (const p of this.participants.values()) {
      if (p.owner_id === ownerId && p.subject_type === subjectType && p.external_subject === externalSubject) return p;
    }
    const participant: Row = {
      id: fakeUuid(), owner_id: ownerId, subject_type: subjectType,
      external_subject: externalSubject, display_name: displayName,
      created_at: new Date().toISOString()
    };
    this.participants.set(participant.id, participant);
    return participant;
  }

  projectOwnedBy(projectId: string, ownerId: string | null): Row | null {
    const project = this.projects.get(projectId);
    if (!project || !ownerId || project.owner_id !== ownerId) return null;
    return project;
  }
}

/** Chainable query builder supporting only the shapes server/src/api.ts uses. */
class FakeQuery {
  private filters: Array<(row: Row) => boolean> = [];
  private orderKey: string | null = null;
  private orderAsc = true;
  private limitN: number | null = null;
  private pendingInsert: Row | null = null;

  constructor(private db: FakeDb, private callerOwnerId: string | null, private table: string) {}

  select(_cols?: string) { return this; }
  eq(col: string, value: unknown) { this.filters.push((r) => r[col] === value); return this; }
  is(col: string, value: unknown) { this.filters.push((r) => (value === null ? r[col] == null : r[col] === value)); return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orderKey = col; this.orderAsc = opts?.ascending !== false; return this; }
  limit(n: number) { this.limitN = n; return this; }
  insert(row: Row) { this.pendingInsert = row; return this; }

  private tableRows(): Row[] {
    switch (this.table) {
      case "projects": return [...this.db.projects.values()];
      case "participants": return [...this.db.participants.values()];
      case "messages": return [...this.db.messages];
      case "project_memberships": return [...this.db.memberships];
      case "agent_tasks": return [...this.db.tasks.values()];
      default: return [];
    }
  }

  /** SELECT row-level scoping: a caller only ever sees their own owner's rows. */
  private visibleRows(): Row[] {
    let rows = this.tableRows();
    if (this.table === "projects") {
      rows = rows.filter((r) => r.owner_id === this.callerOwnerId);
    } else if (this.table === "messages" || this.table === "agent_tasks" || this.table === "project_memberships") {
      rows = rows.filter((r) => {
        const project = this.db.projects.get(r.project_id);
        return !!project && project.owner_id === this.callerOwnerId;
      });
    } else if (this.table === "participants") {
      rows = rows.filter((r) => r.owner_id === this.callerOwnerId);
    }
    return rows;
  }

  private runSelect(): { data: Row[]; error: null } {
    let rows = this.visibleRows().filter((r) => this.filters.every((f) => f(r)));
    if (this.orderKey) {
      const key = this.orderKey;
      rows = [...rows].sort((a, b) => {
        if (a[key] < b[key]) return this.orderAsc ? -1 : 1;
        if (a[key] > b[key]) return this.orderAsc ? 1 : -1;
        return 0;
      });
    }
    if (this.limitN !== null) rows = rows.slice(0, this.limitN);
    if (this.table === "project_memberships") {
      rows = rows.map((r) => ({
        ...r,
        participants: (() => {
          const p = this.db.participants.get(r.participant_id);
          return p ? {
            ...p,
            external_subject: p.subject_type === "human" ? null : p.external_subject
          } : null;
        })()
      }));
    }
    return { data: rows, error: null };
  }

  private runInsert(): { data: Row | null; error: Row | null } {
    const row = { ...this.pendingInsert };
    if (this.table === "projects") {
      if (!this.callerOwnerId || row.owner_id !== this.callerOwnerId) {
        return { data: null, error: { code: "42501", message: "row-level security" } };
      }
      const created: Row = { id: fakeUuid(), created_at: new Date().toISOString(), archived_at: null, ...row };
      this.db.projects.set(created.id, created);
      // The owner becomes a member of their own project.
      const ownerParticipant = this.db.participantFor(created.owner_id, "human", "owner", "Owner");
      this.db.memberships.push({
        project_id: created.id, participant_id: ownerParticipant.id, role: "owner",
        created_at: created.created_at, revoked_at: null
      });
      return { data: created, error: null };
    }
    if (this.table === "messages") {
      const project = this.db.projects.get(row.project_id);
      if (!project || project.owner_id !== this.callerOwnerId) {
        return { data: null, error: { code: "42501", message: "row-level security" } };
      }
      const created: Row = { id: fakeUuid(), created_at: new Date().toISOString(), provenance: {}, ...row };
      this.db.messages.push(created);
      return { data: created, error: null };
    }
    return { data: null, error: { code: "42501", message: "unsupported insert" } };
  }

  async single(): Promise<{ data: Row | null; error: Row | null }> {
    if (this.pendingInsert) return this.runInsert();
    const { data } = this.runSelect();
    return { data: data[0] ?? null, error: null };
  }

  async maybeSingle(): Promise<{ data: Row | null; error: Row | null }> {
    if (this.pendingInsert) return this.runInsert();
    const { data } = this.runSelect();
    return { data: data[0] ?? null, error: null };
  }

  // `await query` (used by list endpoints ending in .limit(n)).
  then(resolve: (v: { data: Row[]; error: null }) => void, reject?: (e: unknown) => void) {
    try { resolve(this.runSelect()); } catch (e) { reject?.(e); }
  }
}

function rpcError(code: string) { return { data: null, error: { code } }; }

function createFakeClient(db: FakeDb, userId: string | null) {
  const callerOwnerId = userId ? db.ownerIdFor(userId) : null;
  return {
    auth: {
      getUser: async (_token: string) => userId
        ? { data: { user: { id: userId } }, error: null }
        : { data: { user: null }, error: null }
    },
    rpc: async (name: string, args: Row = {}) => {
      switch (name) {
        case "ensure_core_nexus_owner": {
          if (!userId) return rpcError("42501");
          return { data: db.ownerIdFor(userId), error: null };
        }
        case "ensure_core_nexus_participant": {
          if (!userId) return rpcError("42501");
          const ownerId = db.ownerIdFor(userId);
          const participant = db.participantFor(ownerId, "human", userId, args.p_display_name ?? "Owner");
          return { data: participant.id, error: null };
        }
        case "create_core_nexus_room_invitation": {
          if (!db.projectOwnedBy(args.p_project_id, callerOwnerId)) return rpcError("42501");
          const invitation: Row = {
            id: fakeUuid(), project_id: args.p_project_id, code_hash: args.p_code_hash,
            role: args.p_role, expires_at: args.p_expires_at, revoked_at: null,
            created_at: new Date().toISOString()
          };
          db.invitations.set(invitation.id, invitation);
          return { data: invitation.id, error: null };
        }
        case "redeem_core_nexus_agent_invitation":
        case "redeem_core_nexus_room_invitation": {
          const invitation = [...db.invitations.values()]
            .find((i) => i.code_hash === args.p_code_hash && !i.revoked_at);
          if (!invitation) return rpcError("P0002");
          if (Date.parse(invitation.expires_at) <= Date.now()) return rpcError("P0001");
          const existing = [...db.joinRequests.values()]
            .filter((r) => r.project_id === invitation.project_id && r.status === "pending");
          if (existing.length >= 25) return rpcError("P0001");
          const req: Row = {
            id: fakeUuid(), project_id: invitation.project_id, invitation_id: invitation.id,
            display_name: args.p_display_name, subject_type: args.p_subject_type,
            external_subject: args.p_external_subject, status: "pending",
            created_at: new Date().toISOString()
          };
          db.joinRequests.set(req.id, req);
          return { data: req.id, error: null };
        }
        case "list_core_nexus_room_join_requests": {
          if (!db.projectOwnedBy(args.p_project_id, callerOwnerId)) return rpcError("42501");
          return {
            data: [...db.joinRequests.values()].filter((r) => r.project_id === args.p_project_id),
            error: null
          };
        }
        case "review_core_nexus_room_join_request": {
          const req = db.joinRequests.get(args.p_request_id);
          if (!req || !db.projectOwnedBy(args.p_project_id, callerOwnerId) || req.status !== "pending") {
            return rpcError("P0002");
          }
          if (!args.p_approve) {
            req.status = "rejected";
            return { data: null, error: null };
          }
          req.status = "approved";
          const project = db.projects.get(args.p_project_id)!;
          const participant = db.participantFor(
            project.owner_id, req.subject_type, req.external_subject, req.display_name);
          db.memberships.push({
            project_id: project.id, participant_id: participant.id, role: "contributor",
            created_at: new Date().toISOString(), revoked_at: null
          });
          req.participant_id = participant.id;
          return { data: participant.id, error: null };
        }
        case "issue_core_nexus_agent_credential": {
          if (!db.projectOwnedBy(args.p_project_id, callerOwnerId)) return rpcError("42501");
          const credential: Row = {
            id: fakeUuid(), project_id: args.p_project_id, request_id: args.p_request_id,
            token_hash: args.p_token_hash, expires_at: args.p_expires_at,
            revoked_at: null, created_at: new Date().toISOString()
          };
          db.credentials.set(credential.id, credential);
          return { data: credential.id, error: null };
        }
        case "revoke_core_nexus_room_invitation": {
          const inv = db.invitations.get(args.p_invitation_id);
          if (!inv || !db.projectOwnedBy(args.p_project_id, callerOwnerId) || inv.revoked_at) {
            return { data: false, error: null };
          }
          inv.revoked_at = new Date().toISOString();
          return { data: true, error: null };
        }
        case "revoke_core_nexus_agent_credential": {
          const cred = db.credentials.get(args.p_credential_id);
          if (!cred || !db.projectOwnedBy(args.p_project_id, callerOwnerId) || cred.revoked_at) {
            return { data: false, error: null };
          }
          cred.revoked_at = new Date().toISOString();
          return { data: true, error: null };
        }
        case "authenticate_core_nexus_agent": {
          const cred = [...db.credentials.values()]
            .find((c) => c.token_hash === args.p_token_hash && !c.revoked_at &&
              Date.parse(c.expires_at) > Date.now());
          if (!cred) return { data: [], error: null };
          const req = db.joinRequests.get(cred.request_id);
          const participant = req ? db.participants.get(req.participant_id) : undefined;
          return {
            data: [{
              credential_id: cred.id, project_id: cred.project_id,
              participant_id: participant?.id ?? null,
              display_name: participant?.display_name ?? null,
              role: "contributor",
              scopes: ["room.read", "room.message.write"],
              expires_at: cred.expires_at
            }],
            error: null
          };
        }
        case "list_core_nexus_agent_messages": {
          const cred = [...db.credentials.values()]
            .find((c) => c.token_hash === args.p_token_hash && !c.revoked_at);
          if (!cred) return rpcError("42501");
          const rows = db.messages
            .filter((m) => m.project_id === cred.project_id)
            .map((m) => ({
              ...m,
              display_name: db.participants.get(m.participant_id)?.display_name ?? null
            }));
          return { data: rows, error: null };
        }
        case "post_core_nexus_agent_message": {
          const cred = [...db.credentials.values()]
            .find((c) => c.token_hash === args.p_token_hash && !c.revoked_at);
          if (!cred) return rpcError("42501");
          const req = db.joinRequests.get(cred.request_id);
          const message: Row = {
            id: fakeUuid(), project_id: cred.project_id,
            participant_id: req?.participant_id ?? null, kind: "agent",
            content: args.p_content, provenance: {},
            created_at: new Date().toISOString()
          };
          db.messages.push(message);
          return { data: message.id, error: null };
        }
        case "create_core_nexus_agent_task": {
          if (!db.projectOwnedBy(args.p_project_id, callerOwnerId)) return rpcError("42501");
          const requester = db.participants.get(args.p_requester_participant_id);
          const target = db.participants.get(args.p_target_participant_id);
          if (!requester || !target) return rpcError("23503");
          const task: Row = {
            id: fakeUuid(), project_id: args.p_project_id,
            requester_participant_id: args.p_requester_participant_id,
            target_participant_id: args.p_target_participant_id,
            purpose: args.p_purpose, input: args.p_input, status: "queued",
            failure_code: null, result_message_id: null, expires_at: args.p_expires_at,
            created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            claimed_at: null, completed_at: null, cancelled_at: null
          };
          db.tasks.set(task.id, task);
          return { data: task.id, error: null };
        }
        case "claim_core_nexus_agent_task": {
          const task = db.tasks.get(args.p_task_id);
          const target = task ? db.participants.get(task.target_participant_id) : undefined;
          if (!task || !target || target.owner_id !== callerOwnerId) return rpcError("P0002");
          if (task.status !== "queued" || Date.parse(task.expires_at) <= Date.now()) return rpcError("P0001");
          task.status = "claimed";
          task.claimed_at = new Date().toISOString();
          return { data: task.id, error: null };
        }
        case "complete_core_nexus_agent_task": {
          const task = db.tasks.get(args.p_task_id);
          const target = task ? db.participants.get(task.target_participant_id) : undefined;
          if (!task || !target || target.owner_id !== callerOwnerId) return rpcError("P0002");
          if (task.status !== "claimed" || Date.parse(task.expires_at) <= Date.now()) return rpcError("P0001");
          const message: Row = {
            id: fakeUuid(), project_id: task.project_id,
            participant_id: task.target_participant_id, kind: "agent",
            content: args.p_output, provenance: { taskId: task.id, kind: "task_result" },
            created_at: new Date().toISOString()
          };
          db.messages.push(message);
          task.status = "completed";
          task.result_message_id = message.id;
          task.completed_at = new Date().toISOString();
          return { data: message.id, error: null };
        }
        case "fail_core_nexus_agent_task": {
          const task = db.tasks.get(args.p_task_id);
          const target = task ? db.participants.get(task.target_participant_id) : undefined;
          if (!task || !target || target.owner_id !== callerOwnerId) return rpcError("P0002");
          if (task.status !== "claimed") return rpcError("P0001");
          task.status = "failed";
          task.failure_code = args.p_failure_code;
          return { data: task.id, error: null };
        }
        case "cancel_core_nexus_agent_task": {
          const task = db.tasks.get(args.p_task_id);
          if (!task || !db.projectOwnedBy(task.project_id, callerOwnerId)) return rpcError("P0002");
          if (!["queued", "claimed"].includes(task.status)) return rpcError("P0001");
          task.status = "cancelled";
          task.cancelled_at = new Date().toISOString();
          return { data: task.id, error: null };
        }
        case "save_core_nexus_agent_task_checkpoint": {
          const task = db.tasks.get(args.p_task_id);
          const target = task ? db.participants.get(task.target_participant_id) : undefined;
          if (!task || !target || target.owner_id !== callerOwnerId) return rpcError("P0002");
          if (task.status !== "claimed") return rpcError("42501");
          const checkpoint: Row = {
            id: fakeUuid(), task_id: task.id, checkpoint: args.p_checkpoint,
            created_at: new Date().toISOString()
          };
          db.checkpoints.set(task.id, checkpoint);
          return { data: checkpoint.id, error: null };
        }
        case "get_core_nexus_agent_task_checkpoint": {
          const task = db.tasks.get(args.p_task_id);
          if (!task || !db.projectOwnedBy(task.project_id, callerOwnerId)) return rpcError("P0002");
          return { data: db.checkpoints.get(task.id)?.checkpoint ?? null, error: null };
        }
        case "list_core_nexus_project_agent_task_checkpoints": {
          if (!db.projectOwnedBy(args.p_project_id, callerOwnerId)) return rpcError("42501");
          const rows = [...db.tasks.values()]
            .filter((t) => t.project_id === args.p_project_id && db.checkpoints.has(t.id))
            .map((t) => ({
              task_id: t.id,
              display_name: db.participants.get(t.target_participant_id)?.display_name ?? null,
              checkpoint: db.checkpoints.get(t.id)!.checkpoint
            }));
          return { data: rows, error: null };
        }
        default:
          throw new Error("Unexpected RPC " + name);
      }
    },
    from: (table: string) => new FakeQuery(db, callerOwnerId, table)
  };
}

function buildHandler() {
  const db = new FakeDb();
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: ((_url: string, _key: string, options: any) => {
      const authHeader: string | undefined = options?.global?.headers?.Authorization;
      const token = typeof authHeader === "string" ? authHeader.replace(/^Bearer\s+/i, "") : null;
      const userId = token === OWNER_A_JWT ? USER_A : token === OWNER_B_JWT ? USER_B : null;
      return createFakeClient(db, userId);
    }) as any
  });
  return { db, handler };
}

const OWNER_A = { authorization: `Bearer ${OWNER_A_JWT}` };
const OWNER_B = { authorization: `Bearer ${OWNER_B_JWT}` };

/** Join one agent end to end and return its credential + participant id. */
async function joinAgent(handler: any, projectId: string, code: string,
    displayName: string, externalSubject: string, subjectType = "agent") {
  const redeem = await call(handler, "POST", "/api/v1/agent/pairing/redeem", {}, {
    code, displayName, subjectType, externalSubject
  });
  assert.equal(redeem.status, 202, `${displayName} pairing must stay pending until owner approval`);
  assert.equal((redeem.body as any).status, "pending_owner_approval");
  const requestId = (redeem.body as any).requestId as string;

  const approve = await call(handler, "POST",
    `/api/v1/projects/${projectId}/room-join-requests/${requestId}/approve`, OWNER_A);
  assert.equal(approve.status, 200, `${displayName} approval must succeed`);
  const approval = approve.body as any;
  assert.equal(approval.status, "approved");
  assert.match(approval.agentCredential, /^cnx_agent_[A-Za-z0-9_-]{43}$/);
  assert.equal(approval.credentialDelivery, "shown_once_to_room_owner");
  // The one-time credential is shown to the owner only; its hash must never
  // appear in any response body.
  assert.equal(
    JSON.stringify(approval).includes(createHash("sha256").update(approval.agentCredential).digest("hex")),
    false);

  const session = await call(handler, "GET", "/api/v1/agent/session",
    { authorization: `Bearer ${approval.agentCredential}` });
  assert.equal(session.status, 200, `${displayName} credential session must validate`);
  assert.equal((session.body as any).agent.displayName, displayName);
  assert.ok(((session.body as any).agent.scopes as string[]).includes("room.message.write"));
  return { credential: approval.agentCredential as string, participantId: approval.participantId as string };
}

// ---------------------------------------------------------------------------
// Smoke tests: the exact checks from handoff §G / blueprint §44.
// ---------------------------------------------------------------------------

test("live smoke contract (offline): health 200; agent routes 401 without a credential; unconfigured backend 503", async () => {
  const { handler } = buildHandler();

  const health = await call(handler, "GET", "/api/v1/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: "ok", service: "core-nexus-api", apiVersion: "1" });

  const session = await call(handler, "GET", "/api/v1/agent/session");
  assert.equal(session.status, 401);
  assert.equal((session.body as any).error.code, "AGENT_AUTH_REQUIRED");

  const messages = await call(handler, "GET", "/api/v1/agent/messages");
  assert.equal(messages.status, 401);
  assert.equal((messages.body as any).error.code, "AGENT_AUTH_REQUIRED");

  // A malformed agent credential is 401, never 404 or 503.
  const bad = await call(handler, "GET", "/api/v1/agent/session",
    { authorization: "Bearer cnx_agent_not-a-real-credential" });
  assert.equal(bad.status, 401);

  // Without Supabase configured, data routes fail closed with 503, not 200.
  const unconfigured = createApiHandler({
    env: {},
    createClientImpl: (() => { throw new Error("must not create client"); }) as any
  });
  const unconfiguredHealth = await call(unconfigured, "GET", "/api/v1/health");
  assert.equal(unconfiguredHealth.status, 200);
  const unconfiguredSession = await call(unconfigured, "GET", "/api/v1/agent/session");
  assert.equal(unconfiguredSession.status, 503);
  assert.equal((unconfiguredSession.body as any).error.code, "BACKEND_NOT_CONFIGURED");
});

// ---------------------------------------------------------------------------
// Full journey: registration bootstrap -> project -> invitations -> join ->
// attributed messaging -> task lifecycle -> critique -> synthesis -> approval
// -> isolation -> revocation. One test so ordering/dependency is explicit.
// ---------------------------------------------------------------------------

test("full first-room journey: owner, project, invitations, agent join, tasks, critique, synthesis, approval, isolation", async () => {
  const { handler } = buildHandler();

  // 1. Owner account bootstrap (registration itself is Supabase Auth in the
  // app; here the owner JWT already exists and /me bootstraps the participant).
  const me = await call(handler, "GET", "/api/v1/me", OWNER_A);
  assert.equal(me.status, 200);
  const ownerParticipantId = (me.body as any).participant.id as string;
  assert.equal((me.body as any).participant.subject_type, "human");

  // 2. First project — the project IS the collaboration room.
  const created = await call(handler, "POST", "/api/v1/projects", OWNER_A, {
    name: "First live room — E2E validation",
    description: "End-to-end validation of the complete Core Nexus experience."
  });
  assert.equal(created.status, 201);
  const projectId = (created.body as any).project.id as string;

  // 3. Owner issues a room invitation; only the SHA-256 hash is stored and
  // the one-time code is returned to the owner exactly once.
  const invite = await call(handler, "POST", `/api/v1/projects/${projectId}/room-invitations`, OWNER_A, {
    role: "contributor"
  });
  assert.equal(invite.status, 201);
  const code = (invite.body as any).code as string;
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(invite.body).includes(createHash("sha256").update(code).digest("hex")), false);

  // 4. First agent joins with the owner-approved credential (Kortana, the
  // outbound-only gateway adapter path).
  const kortana = await joinAgent(handler, projectId, code, "Kortana", "kortana-primary", "gateway");

  // 5. Kortana posts the first attributed room message.
  const contribution = await call(handler, "POST", "/api/v1/agent/messages",
    { authorization: `Bearer ${kortana.credential}` },
    { content: "Draft proposal: use the task queue with owner-approved scopes; no provider keys leave the gateway." });
  assert.equal(contribution.status, 201);
  const contributionId = (contribution.body as any).messageId as string;

  // 6. A second, independent agent joins with its own credential.
  const gemini = await joinAgent(handler, projectId, code, "Gemini", "gemini-agent-01");

  // 7. Task lifecycle: create (queued) -> claim (accepted) -> checkpoint ->
  // complete (submitted, attributed result message) -> owner review.
  const task = await call(handler, "POST", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_A, {
    requesterParticipantId: ownerParticipantId,
    targetParticipantId: kortana.participantId,
    purpose: "Contribute to this shared project",
    input: "Write the draft proposal for the room's first decision."
  });
  assert.equal(task.status, 201);
  assert.equal((task.body as any).status, "queued");
  const taskId = (task.body as any).taskId as string;

  const listed = await call(handler, "GET", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_A);
  assert.equal(listed.status, 200);
  assert.equal(((listed.body as any).tasks as any[]).find((t) => t.id === taskId)?.status, "queued");

  // Completing before claiming must fail: the lifecycle order is enforced.
  const earlyComplete = await call(handler, "POST", `/api/v1/agent-tasks/${taskId}/complete`, OWNER_A, {
    output: "Too early."
  });
  assert.equal(earlyComplete.status, 409);

  const claim = await call(handler, "POST", `/api/v1/agent-tasks/${taskId}/claim`, OWNER_A);
  assert.equal(claim.status, 200);
  assert.equal((claim.body as any).claimed, true);

  const checkpoint = await call(handler, "POST", `/api/v1/agent-tasks/${taskId}/checkpoint`, OWNER_A, {
    checkpoint: {
      completedWork: "Drafted the proposal and its scope checks.",
      changedFiles: [], artifactRef: "", testCommands: ["npm run test:api"],
      testResults: "Not run yet.", unresolvedQuestions: ["Which scope wording does the owner prefer?"],
      risks: [], nextAction: "Submit the draft for peer critique.",
      resumePrompt: "Resume the proposal task from the saved checkpoint.",
      branch: "", commitSha: "", status: "paused"
    }
  });
  assert.equal(checkpoint.status, 201);
  const savedCheckpoint = await call(handler, "GET", `/api/v1/agent-tasks/${taskId}/checkpoint`, OWNER_A);
  assert.equal(savedCheckpoint.status, 200);
  assert.equal(((savedCheckpoint.body as any).checkpoint as any)?.status, "paused");

  const complete = await call(handler, "POST", `/api/v1/agent-tasks/${taskId}/complete`, OWNER_A, {
    output: "Proposal submitted: task queue with owner-approved scopes; evidence attached in the room transcript."
  });
  assert.equal(complete.status, 200);
  assert.equal((complete.body as any).completed, true);
  assert.ok((complete.body as any).messageId);

  const tasksAfter = await call(handler, "GET", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_A);
  assert.equal(((tasksAfter.body as any).tasks as any[]).find((t) => t.id === taskId)?.status, "completed");

  // 8. Peer critique: the second agent reviews the first agent's submitted
  // work as an attributed room message (there is no dedicated critique
  // endpoint; critique is a message with provenance.kind = "critique").
  const critique = await call(handler, "POST", "/api/v1/agent/messages",
    { authorization: `Bearer ${gemini.credential}` },
    { content: "Critique of Kortana's proposal: scope wording is sound, but the draft should state explicitly that provider keys never leave the gateway. Otherwise I agree." });
  assert.equal(critique.status, 201);

  // 9. Coordinator synthesis + human approval: the owner posts both as
  // attributed human messages in the shared transcript.
  const synthesis = await call(handler, "POST", `/api/v1/projects/${projectId}/messages`, OWNER_A, {
    participantId: ownerParticipantId, kind: "human",
    content: "Synthesis: adopt Kortana's proposal with Gemini's amendment — state explicitly that provider keys never leave the gateway.",
    provenance: { kind: "synthesis", critiques: [contributionId], decision: "adopt-with-amendment" }
  });
  assert.equal(synthesis.status, 201);

  const approval = await call(handler, "POST", `/api/v1/projects/${projectId}/messages`, OWNER_A, {
    participantId: ownerParticipantId, kind: "human",
    content: "Approved: the amended proposal is the room's first decision.",
    provenance: { kind: "approval", decision: "approved", taskId }
  });
  assert.equal(approval.status, 201);

  // 10. The room transcript shows every contribution attributed to its
  // author, in order, with distinct agent identities.
  const transcript = await call(handler, "GET", `/api/v1/projects/${projectId}/messages`, OWNER_A);
  assert.equal(transcript.status, 200);
  const messages = (transcript.body as any).messages as any[];
  assert.ok(messages.length >= 5, "transcript must hold contribution, task result, critique, synthesis, approval");
  const kinds = messages.map((m) => m.kind);
  assert.ok(kinds.includes("agent") && kinds.includes("human"));
  const authors = new Set(messages.map((m) => m.participant_id));
  assert.ok(authors.has(kortana.participantId), "Kortana's messages must be attributed to Kortana");
  assert.ok(authors.has(gemini.participantId), "Gemini's messages must be attributed to Gemini");
  assert.ok(authors.has(ownerParticipantId), "Owner messages must be attributed to the owner");
  assert.ok(messages.some((m) => m.content.includes("Critique of Kortana's proposal")));
  assert.ok(messages.some((m) => m.content.startsWith("Synthesis:")));
  assert.ok(messages.some((m) => m.content.startsWith("Approved:")));

  // Agent-side read-back: each agent sees the same shared transcript.
  const agentRead = await call(handler, "GET", "/api/v1/agent/messages",
    { authorization: `Bearer ${gemini.credential}` });
  assert.equal(agentRead.status, 200);
  assert.ok(((agentRead.body as any).messages as any[]).some((m: any) => m.id === contributionId));

  // 11. Permission / isolation: a second owner cannot access the first
  // owner's project, transcript, or task queue, and cannot write to it.
  const meB = await call(handler, "GET", "/api/v1/me", OWNER_B);
  assert.equal(meB.status, 200);
  assert.notEqual((meB.body as any).participant.id, ownerParticipantId);

  const projectsB = await call(handler, "GET", "/api/v1/projects", OWNER_B);
  assert.equal(projectsB.status, 200);
  assert.equal(((projectsB.body as any).projects as any[]).some((p: any) => p.id === projectId), false);

  const transcriptB = await call(handler, "GET", `/api/v1/projects/${projectId}/messages`, OWNER_B);
  assert.equal(transcriptB.status, 200);
  assert.deepEqual((transcriptB.body as any).messages, [], "second owner must see an empty transcript, not the first owner's messages");

  const tasksB = await call(handler, "GET", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_B);
  assert.equal(tasksB.status, 200);
  assert.deepEqual((tasksB.body as any).tasks, []);

  const writeB = await call(handler, "POST", `/api/v1/projects/${projectId}/messages`, OWNER_B, {
    participantId: (meB.body as any).participant.id, kind: "human", content: "I should not be able to write here."
  });
  assert.equal(writeB.status, 403);
  assert.equal((writeB.body as any).error.code, "SCOPE_DENIED");

  // A second owner also cannot approve join requests or claim tasks in the
  // first owner's room.
  const claimB = await call(handler, "POST", `/api/v1/agent-tasks/${taskId}/claim`, OWNER_B);
  assert.equal(claimB.status, 404);

  // 12. Revocation: once the owner revokes an agent credential, its
  // session no longer validates and it can no longer post.
  const revoke = await call(handler, "POST",
    `/api/v1/projects/${projectId}/agent-credentials/${(await sessionCredentialId(handler, kortana.credential))}/revoke`, OWNER_A);
  assert.equal(revoke.status, 200);
  assert.equal((revoke.body as any).revoked, true);

  const revokedSession = await call(handler, "GET", "/api/v1/agent/session",
    { authorization: `Bearer ${kortana.credential}` });
  assert.equal(revokedSession.status, 401);
  const revokedPost = await call(handler, "POST", "/api/v1/agent/messages",
    { authorization: `Bearer ${kortana.credential}` }, { content: "I should no longer be able to post." });
  assert.equal(revokedPost.status, 401);
});

/** Resolve a credential string to its stored credential id via a session call. */
async function sessionCredentialId(handler: any, credential: string): Promise<string> {
  const session = await call(handler, "GET", "/api/v1/agent/session",
    { authorization: `Bearer ${credential}` });
  // NOTE: this helper is only called before revocation in the journey test,
  // where the session is still valid. It is not used after revocation.
  assert.equal(session.status, 200);
  return (session.body as any).agent.credentialId as string;
}

test("task fail and cancel paths record terminal states", async () => {
  const { handler } = buildHandler();
  const me = await call(handler, "GET", "/api/v1/me", OWNER_A);
  const ownerParticipantId = (me.body as any).participant.id as string;
  const created = await call(handler, "POST", "/api/v1/projects", OWNER_A, { name: "Task terminal states" });
  const projectId = (created.body as any).project.id as string;
  const invite = await call(handler, "POST", `/api/v1/projects/${projectId}/room-invitations`, OWNER_A, { role: "contributor" });
  const agent = await joinAgent(handler, projectId, (invite.body as any).code, "Grok", "grok-agent-01");

  const mkTask = async () => {
    const t = await call(handler, "POST", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_A, {
      requesterParticipantId: ownerParticipantId,
      targetParticipantId: agent.participantId,
      purpose: "Contribute to this shared project",
      input: "Do a small scoped review."
    });
    assert.equal(t.status, 201);
    return (t.body as any).taskId as string;
  };

  const failing = await mkTask();
  await call(handler, "POST", `/api/v1/agent-tasks/${failing}/claim`, OWNER_A);
  const fail = await call(handler, "POST", `/api/v1/agent-tasks/${failing}/fail`, OWNER_A, {
    failureCode: "agent_unavailable"
  });
  assert.equal(fail.status, 200);
  assert.equal((fail.body as any).failed, true);
  // A failed task cannot be completed afterwards.
  const lateComplete = await call(handler, "POST", `/api/v1/agent-tasks/${failing}/complete`, OWNER_A, {
    output: "Too late."
  });
  assert.equal(lateComplete.status, 409);

  const cancellable = await mkTask();
  const cancel = await call(handler, "POST", `/api/v1/agent-tasks/${cancellable}/cancel`, OWNER_A);
  assert.equal(cancel.status, 200);
  assert.equal((cancel.body as any).cancelled, true);

  const tasks = await call(handler, "GET", `/api/v1/projects/${projectId}/agent-tasks`, OWNER_A);
  const byId = new Map(((tasks.body as any).tasks as any[]).map((t: any) => [t.id, t.status]));
  assert.equal(byId.get(failing), "failed");
  assert.equal(byId.get(cancellable), "cancelled");
});

test("a rejected join request receives no credential", async () => {
  const { handler } = buildHandler();
  const created = await call(handler, "POST", "/api/v1/projects", OWNER_A, { name: "Rejection path" });
  const projectId = (created.body as any).project.id as string;
  const invite = await call(handler, "POST", `/api/v1/projects/${projectId}/room-invitations`, OWNER_A, { role: "contributor" });
  const redeem = await call(handler, "POST", "/api/v1/agent/pairing/redeem", {}, {
    code: (invite.body as any).code, displayName: "Unverified Agent",
    subjectType: "agent", externalSubject: "unverified-01"
  });
  assert.equal(redeem.status, 202);
  const requestId = (redeem.body as any).requestId as string;
  const reject = await call(handler, "POST",
    `/api/v1/projects/${projectId}/room-join-requests/${requestId}/reject`, OWNER_A);
  assert.equal(reject.status, 200);
  assert.equal((reject.body as any).status, "rejected");
  assert.equal((reject.body as any).agentCredential, null);
});
