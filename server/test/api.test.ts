import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  bearerToken,
  createApiHandler,
  normalizeApiPath,
  validateCreateProject,
  validateAgentTaskCheckpoint,
  validateVoiceConsent,
  resolveApiDispatchUrl
} from "../src/api.js";

const TEST_ENV = { DATABASE_URL: "postgres://localhost/core-nexus-test" };
const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";

// A fake pg Pool. The fake client's query() dispatches on the SQL text and
// records every call (including the SET LOCAL from db.ts). Unrecognised
// statements return empty rows, so fire-and-forget metering never breaks a
// test. `handler` answers the statements the test cares about.
type SqlHandler = (text: string, params: unknown[]) => { rows: unknown[] };
function fakePool(handler: SqlHandler) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  const connectCalls: string[] = [];
  const client = {
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (text.startsWith("SET LOCAL")) return { rows: [] };
      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rows: [] };
      return handler(text, params);
    },
    release: () => {},
  };
  const pool = {
    connect: async () => { connectCalls.push("connect"); return client; },
  };
  return { pool: pool as any, calls, connectCalls };
}

// Default dispatcher: the owner bootstrap always succeeds; membership
// checks pass; everything else returns empty rows unless overridden.
function baseHandler(overrides: Array<[string, (text: string, params: unknown[]) => { rows: unknown[] }]> = []): SqlHandler {
  return (text, params) => {
    for (const [needle, fn] of overrides) {
      if (text.includes(needle)) return fn(text, params);
    }
    if (text.includes("INSERT INTO owners")) return { rows: [{ id: OWNER_ID }] };
    if (text.includes("AS ok")) return { rows: [{ ok: true }] };
    if (text.includes("FROM plan_limits")) {
      return { rows: [{ plan: "free", max_projects_per_account: 5, max_members_per_project: 50, message_retention_days: 90, max_api_requests_per_minute: 60 }] };
    }
    if (text.includes("COUNT(*)")) return { rows: [{ n: "0" }] };
    return { rows: [] };
  };
}

function verifyStub() {
  const calls: string[] = [];
  return {
    calls,
    impl: async (_env: NodeJS.ProcessEnv, token: string) => {
      calls.push(token);
      return { accountId: ACCOUNT_ID, plan: "free" };
    },
  };
}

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

function sqlIncludes(calls: Array<{ text: string }>, needle: string) {
  return calls.some((call) => call.text.includes(needle));
}

test("bearer parsing rejects missing, malformed, and multi-value authorization headers", () => {
  assert.equal(bearerToken(undefined), null);
  assert.equal(bearerToken(["Bearer a"]), null);
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken("Bearer token-123"), "token-123");
});

test("API path normalization strips only the public /api/v1 prefix", () => {
  assert.equal(normalizeApiPath("/api/v1/projects"), "/projects");
  assert.equal(normalizeApiPath("/api/v1"), "/");
  assert.equal(normalizeApiPath("/health"), "/health");
});

test("project validation bounds name and description", () => {
  assert.deepEqual(validateCreateProject({ name: "  Alpha  ", description: "A room" }), {
    name: "Alpha", description: "A room"
  });
  assert.equal(validateCreateProject({ name: "" }), null);
  assert.equal(validateCreateProject({ name: "x".repeat(121) }), null);
  assert.equal(validateCreateProject({ name: "Alpha", description: "x".repeat(4001) }), null);
});

test("project members can list active shared voice sessions", async () => {
  const rows = [{
    id: "55555555-5555-4555-8555-555555555555",
    project_id: PROJECT_ID,
    created_at: "2026-12-11T00:00:00.000Z",
    ended_at: null
  }];
  const { pool, calls } = fakePool(baseHandler([
    ["FROM voice_sessions", () => ({ rows })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "GET",
    `/api/v1/projects/${PROJECT_ID}/voice-sessions`,
    { authorization: "Bearer user-jwt" }
  ), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { sessions: rows });
  assert.ok(sqlIncludes(calls, "FROM voice_sessions"));
});

test("GET /voice/sessions/:id/consents/me returns only the authenticated participant's saved consent", async () => {
  const participantId = "33333333-3333-4333-8333-333333333333";
  const sessionId = "55555555-5555-4555-8555-555555555555";
  const consent = {
    session_id: sessionId,
    participant_id: participantId,
    transcription: true,
    translation: false,
    synthesis: false,
    voice_preserving_dubbing: false,
    updated_at: "2026-12-11T00:00:00.000Z"
  };
  const { pool, calls } = fakePool(baseHandler([
    ["ensure_core_nexus_participant", () => ({ rows: [{ result: participantId }] })],
    ["FROM voice_sessions WHERE id", () => ({ rows: [{ project_id: PROJECT_ID }] })],
    ["FROM voice_consents", () => ({ rows: [consent] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "GET",
    `/api/v1/voice/sessions/${sessionId}/consents/me`,
    { authorization: "Bearer user-jwt" }
  ), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { consent });
  assert.ok(sqlIncludes(calls, "ensure_core_nexus_participant"));
  const consentCall = calls.find((call) => call.text.includes("FROM voice_consents"));
  assert.ok(consentCall);
  assert.deepEqual(consentCall.params, [sessionId, participantId]);
});

test("voice consent requires explicit booleans and separate dubbing consent", () => {
  assert.equal(validateVoiceConsent({
    transcription: true, translation: true, synthesis: false, voicePreservingDubbing: true
  }), null);
  assert.deepEqual(validateVoiceConsent({
    transcription: true, translation: false, synthesis: true, voicePreservingDubbing: true
  }), {
    transcription: true, translation: false, synthesis: true, voice_preserving_dubbing: true
  });
});

test("health is public and reports no infrastructure details", async () => {
  const { pool, connectCalls } = fakePool(() => { throw new Error("must not create pool"); });
  const handler = createApiHandler({
    env: {},
    pool,
    verifyAccessTokenImpl: async () => { throw new Error("must not verify"); },
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/health"), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { status: "ok", service: "core-nexus-api", apiVersion: "1" });
  assert.equal(connectCalls.length, 0);
  assert.equal(state.headers["Cache-Control"], "no-store");
});

test("a project member can register their existing local gateway as a room participant", async () => {
  const { pool, calls } = fakePool(baseHandler([
    ["register_core_nexus_gateway_participant", (_text, params) => {
      assert.equal(params[2], "kortana-gateway");
      return { rows: [{ result: "33333333-3333-4333-8333-333333333333" }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "POST",
    `/api/v1/projects/${PROJECT_ID}/gateway-participants`,
    {
      authorization: "Bearer user-jwt"
    },
    { gatewayId: "kortana-gateway", displayName: "Kortana" }
  ), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, {
    participantId: "33333333-3333-4333-8333-333333333333",
    registered: true
  });
  assert.ok(sqlIncludes(calls, "register_core_nexus_gateway_participant"));
});

test("protected routes reject requests without a bearer token before creating a database client", async () => {
  const { pool, connectCalls } = fakePool(() => { throw new Error("must not create client"); });
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: async () => { throw new Error("must not verify"); },
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects"), res);
  assert.equal(state.status, 401);
  assert.equal((state.body as any).error.code, "AUTH_REQUIRED");
  assert.equal(connectCalls.length, 0);
});

test("protected routes fail closed when the database is not configured", async () => {
  const { pool, connectCalls } = fakePool(() => { throw new Error("must not create client"); });
  const handler = createApiHandler({
    env: {},
    pool,
    verifyAccessTokenImpl: async () => { throw new Error("must not verify"); },
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects", { authorization: "Bearer token-123" }), res);
  assert.equal(state.status, 503);
  assert.equal((state.body as any).error.code, "BACKEND_NOT_CONFIGURED");
  assert.equal(connectCalls.length, 0);
});

test("database permission denials are returned as a sanitized forbidden response", async () => {
  const { pool } = fakePool(baseHandler([
    ["INSERT INTO projects", () => { throw { code: "42501", message: "internal RLS details" }; }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/projects", { authorization: "Bearer user-jwt" }, { name: "Alpha" }), res);
  assert.equal(state.status, 403);
  assert.equal((state.body as any).error.code, "SCOPE_DENIED");
  assert.equal(JSON.stringify(state.body).includes("internal RLS details"), false);
});

test("project creation enforces the free plan project limit", async () => {
  const { pool, calls } = fakePool(baseHandler([
    ["COUNT(*)", () => ({ rows: [{ n: "5" }] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/projects", { authorization: "Bearer user-jwt" }, { name: "Alpha" }), res);
  assert.equal(state.status, 403);
  assert.equal((state.body as any).error.code, "PLAN_LIMIT");
  assert.equal(sqlIncludes(calls, "INSERT INTO projects"), false);
});

test("agent invitations require an explicit owner-selected external subject", async () => {
  const { pool, calls } = fakePool(baseHandler());
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/invitations/33333333-3333-4333-8333-333333333333/accept",
    { authorization: "Bearer user-jwt" }, { displayName: "My Agent", subjectType: "agent" }), res);
  assert.equal(state.status, 400);
  assert.equal((state.body as any).error.code, "INVALID_REQUEST");
  assert.equal(sqlIncludes(calls, "accept_core_nexus_invitation"), false);
  assert.ok(sqlIncludes(calls, "INSERT INTO owners"));
});

test("invitees can list pending invitations through their authenticated scope", async () => {
  const { pool, calls } = fakePool(baseHandler());
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/invitations", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { invitations: [] });
  const listCall = calls.find((call) => call.text.includes("FROM project_invitations"));
  assert.ok(listCall);
  assert.equal(listCall.params[0], ACCOUNT_ID);
  assert.ok(listCall.text.includes("invitee_auth_subject"));
  assert.ok(listCall.text.includes("accepted_at IS NULL"));
  assert.ok(listCall.text.includes("revoked_at IS NULL"));
});

test("the API verifies the bearer JWT itself and creates its pool from DATABASE_URL only", async () => {
  let poolCreatedFrom: unknown;
  let poolCreateCount = 0;
  const { pool, connectCalls } = fakePool(baseHandler([
    ["FROM projects p", () => ({ rows: [] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { DATABASE_URL: "postgres://localhost/core-nexus-test", SUPABASE_SERVICE_ROLE_KEY: "must-not-be-used" },
    createPoolImpl: ((env: NodeJS.ProcessEnv) => {
      poolCreateCount += 1;
      poolCreatedFrom = env.DATABASE_URL;
      return pool;
    }) as any,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.equal(poolCreateCount, 1);
  assert.equal(poolCreatedFrom, "postgres://localhost/core-nexus-test");
  assert.deepEqual(verify.calls, ["user-jwt"]);
  assert.ok(connectCalls.length > 0);
});

test("GET /me bootstraps and returns the authenticated human participant", async () => {
  const participant = {
    id: "33333333-3333-4333-8333-333333333333",
    display_name: "Owner A",
    subject_type: "human"
  };
  const { pool, calls } = fakePool(baseHandler([
    ["ensure_core_nexus_participant", (_text, params) => {
      assert.equal(params[1], null);
      return { rows: [{ result: participant.id }] };
    }],
    ["FROM participants WHERE id", () => ({ rows: [participant] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/me", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { participant });
  assert.ok(sqlIncludes(calls, "ensure_core_nexus_participant"));
  const selectCall = calls.find((call) => call.text.includes("FROM participants WHERE id"));
  assert.ok(selectCall);
  assert.deepEqual(selectCall.params, [participant.id, OWNER_ID]);
});

test("requesters can queue a task only with explicit target and purpose fields", async () => {
  const taskId = "66666666-6666-4666-8666-666666666666";
  let createParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["create_core_nexus_agent_task", (_text, params) => {
      createParams = params;
      return { rows: [{ result: taskId }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/agent-tasks`,
    { authorization: "Bearer user-jwt" }, {
      requesterParticipantId: "33333333-3333-4333-8333-333333333333",
      targetParticipantId: "55555555-5555-4555-8555-555555555555",
      purpose: "Contribute to this shared project",
      input: "Review the current proposal."
    }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { taskId, status: "queued" });
  assert.ok(sqlIncludes(calls, "create_core_nexus_agent_task"));
  assert.equal(createParams[0], ACCOUNT_ID);
  assert.equal(createParams[3], "55555555-5555-4555-8555-555555555555");
  assert.equal(createParams[5], "Review the current proposal.");
});

test("task completion is delegated to the owner-checked database function", async () => {
  const messageId = "77777777-7777-4777-8777-777777777777";
  let completeParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["complete_core_nexus_agent_task", (_text, params) => {
      completeParams = params;
      return { rows: [{ result: messageId }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/agent-tasks/66666666-6666-4666-8666-666666666666/complete",
    { authorization: "Bearer user-jwt" }, { output: "A scoped agent contribution." }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, {
    taskId: "66666666-6666-4666-8666-666666666666",
    completed: true,
    messageId
  });
  assert.ok(sqlIncludes(calls, "complete_core_nexus_agent_task"));
  assert.equal(completeParams[2], "A scoped agent contribution.");
});

test("task failure accepts only a short code, never exception text", async () => {
  let called = false;
  const { pool } = fakePool(baseHandler([
    ["fail_core_nexus_agent_task", (_text, params) => {
      called = true;
      assert.equal(params[2], "agent_unavailable");
      return { rows: [{ result: "66666666-6666-4666-8666-666666666666" }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/agent-tasks/66666666-6666-4666-8666-666666666666/fail",
    { authorization: "Bearer user-jwt" }, { failureCode: "agent_unavailable" }), res);
  assert.equal(state.status, 200);
  assert.equal(called, true);
  const invalid = responseRecorder();
  await handler(request("POST", "/api/v1/agent-tasks/66666666-6666-4666-8666-666666666666/fail",
    { authorization: "Bearer user-jwt" }, { failureCode: "SECRET=do-not-send" }), invalid.res);
  assert.equal(invalid.state.status, 400);
});

test("project members can read only the safe agent grant metadata RPC", async () => {
  const grants = [{
    delegation_id: "88888888-8888-4888-8888-888888888888",
    subject_participant_id: "55555555-5555-4555-8555-555555555555",
    purpose: "Contribute to this shared project",
    allowed_actions: ["contribute"],
    expires_at: "2026-12-12T00:00:00.000Z",
    revoked_at: null
  }];
  let grantsParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["list_core_nexus_project_agent_grants", (_text, params) => {
      grantsParams = params;
      return { rows: grants };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/agent-grants`,
    { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { grants });
  assert.ok(sqlIncludes(calls, "list_core_nexus_project_agent_grants"));
  assert.equal(grantsParams[1], PROJECT_ID);
});

test("project members can list the shared agent task queue", async () => {
  const taskRows = [{ id: "66666666-6666-4666-8666-666666666666", status: "queued" }];
  const { pool, calls } = fakePool(baseHandler([
    ["FROM agent_tasks", (_text, params) => {
      assert.equal(params[0], PROJECT_ID);
      return { rows: taskRows };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/agent-tasks`,
    { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { tasks: taskRows });
  assert.ok(sqlIncludes(calls, "FROM agent_tasks"));
});

test("room messages support cursor polling, oldest first", async () => {
  const cursorId = "11111111-1111-4111-8111-111111111111";
  const messageRows = [{
    id: "22222222-2222-4222-8222-222222222222",
    project_id: PROJECT_ID,
    participant_id: "33333333-3333-4333-8333-333333333333",
    kind: "human",
    content: "Hello",
    provenance: {},
    created_at: "2026-12-12T00:00:00.000Z"
  }];
  const { pool, calls } = fakePool(baseHandler([
    ["FROM messages WHERE id", () => ({ rows: [{ created_at: "2026-12-11T00:00:00.000Z", id: cursorId }] })],
    ["FROM messages", () => ({ rows: messageRows })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/messages?after=${cursorId}`,
    { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { messages: messageRows });
  const listCall = calls.find((call) => call.text.includes("FROM messages") && !call.text.includes("WHERE id"));
  assert.ok(listCall);
  assert.equal(listCall.params[0], PROJECT_ID);
  assert.equal(listCall.params[2], cursorId);
  assert.ok(listCall.text.includes("ORDER BY created_at ASC"));
});

test("room invitation creation returns a one-time code and stores only its SHA-256 hash", async () => {
  const { createHash } = await import("node:crypto");
  let rpcParams: unknown[] = [];
  const invitationId = "66666666-6666-4666-8666-666666666666";
  const { pool } = fakePool(baseHandler([
    ["create_core_nexus_room_invitation", (_text, params) => {
      rpcParams = params;
      return { rows: [{ result: invitationId }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "POST",
    `/api/v1/projects/${PROJECT_ID}/room-invitations`,
    { authorization: "Bearer user-jwt" },
    { role: "contributor" }
  ), res);
  assert.equal(state.status, 201);
  const body = state.body as any;
  assert.equal(body.invitation.id, invitationId);
  assert.match(body.code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(rpcParams[2], createHash("sha256").update(body.code).digest("hex"));
  assert.equal(JSON.stringify(body).includes(rpcParams[2] as string), false);
});

test("room invitation redemption hashes the code and creates only a pending approval request", async () => {
  const { createHash } = await import("node:crypto");
  const code = "A".repeat(43);
  const requestId = "77777777-7777-4777-8777-777777777777";
  let rpcParams: unknown[] = [];
  const { pool } = fakePool(baseHandler([
    ["redeem_core_nexus_room_invitation", (_text, params) => {
      rpcParams = params;
      return { rows: [{ result: requestId }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/room-invitations/redeem", { authorization: "Bearer owner-jwt" }, {
    code, displayName: "Gemini", subjectType: "agent", externalSubject: "gemini-agent-01"
  }), res);
  assert.equal(state.status, 202);
  assert.deepEqual(state.body, { requestId, status: "pending_owner_approval" });
  assert.equal(rpcParams[1], createHash("sha256").update(code).digest("hex"));
  assert.equal(rpcParams[4], "gemini-agent-01");
});

test("room invitation redemption rejects malformed codes and unsupported participant types", async () => {
  const { pool, calls } = fakePool(baseHandler());
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/room-invitations/redeem", { authorization: "Bearer owner-jwt" }, {
    code: "short", displayName: "Unknown", subjectType: "human", externalSubject: "human-01"
  }), res);
  assert.equal(state.status, 400);
  assert.equal(sqlIncludes(calls, "redeem_core_nexus_room_invitation"), false);
});

test("only the project owner can approve a pending room join request through the review RPC", async () => {
  const projectId = PROJECT_ID;
  const requestId = "77777777-7777-4777-8777-777777777777";
  const participantId = "88888888-8888-4888-8888-888888888888";
  let reviewParams: unknown[] = [];
  let issueParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["review_core_nexus_room_join_request", (_text, params) => {
      reviewParams = params;
      return { rows: [{ result: participantId }] };
    }],
    ["issue_core_nexus_agent_credential", (_text, params) => {
      issueParams = params;
      return { rows: [{ result: "99999999-9999-4999-8999-999999999999" }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${projectId}/room-join-requests/${requestId}/approve`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(reviewParams, [ACCOUNT_ID, projectId, requestId, true]);
  assert.ok(sqlIncludes(calls, "issue_core_nexus_agent_credential"));
  assert.equal(issueParams[1], projectId);
  assert.equal(issueParams[2], requestId);
  const response = state.body as any;
  assert.equal(response.requestId, requestId);
  assert.equal(response.status, "approved");
  assert.equal(response.participantId, participantId);
  assert.match(response.agentCredential, /^cnx_agent_[A-Za-z0-9_-]{43}$/);
});

test("agent task checkpoint validation requires bounded resumable work and evidence fields", () => {
  const valid = {
    completedWork: "Reviewed the API contract.",
    changedFiles: ["server/src/api.ts"],
    artifactRef: "patches/task-123.patch",
    testCommands: ["npm run test:api"],
    testResults: "Passed.",
    unresolvedQuestions: [],
    risks: [],
    nextAction: "Add the reconnect integration test.",
    resumePrompt: "Resume task CN-123 from commit abcdef1.",
    branch: "feat/agent-collaboration-first",
    commitSha: "abcdef1234567",
    status: "paused"
  };
  assert.deepEqual(validateAgentTaskCheckpoint(valid), valid);
  assert.equal(validateAgentTaskCheckpoint({ ...valid, status: "running" }), null);
  assert.equal(validateAgentTaskCheckpoint({ ...valid, changedFiles: "server/src/api.ts" }), null);
  assert.equal(validateAgentTaskCheckpoint({ ...valid, resumePrompt: " " }), null);
  assert.equal(validateAgentTaskCheckpoint({ ...valid, commitSha: "not-a-sha" }), null);
});

test("POST /agent-tasks/:id/checkpoint saves validated checkpoint data through the owner-scoped RPC", async () => {
  const taskId = "99999999-9999-4999-8999-999999999999";
  const checkpointId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const checkpoint = {
    completedWork: "Completed API review.",
    changedFiles: ["server/src/api.ts"],
    artifactRef: "",
    testCommands: ["npm run test:api"],
    testResults: "Passed",
    unresolvedQuestions: [],
    risks: [],
    nextAction: "Continue integration tests.",
    resumePrompt: "Resume from task checkpoint.",
    branch: "feat/agent-collaboration-first",
    commitSha: "abcdef1234567",
    status: "paused"
  };
  let rpcParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["save_core_nexus_agent_task_checkpoint", (_text, params) => {
      rpcParams = params;
      return { rows: [{ result: checkpointId }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${taskId}/checkpoint`, {
    authorization: "Bearer owner-jwt"
  }, { checkpoint }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { checkpointId, taskId, saved: true });
  assert.ok(sqlIncludes(calls, "save_core_nexus_agent_task_checkpoint"));
  assert.deepEqual(rpcParams[2], checkpoint);
});

test("GET /agent-tasks/:id/checkpoint returns the scoped checkpoint RPC result", async () => {
  const taskId = "99999999-9999-4999-8999-999999999999";
  const checkpoint = { taskId, checkpoint: { status: "paused", nextAction: "Resume review" } };
  const { pool, calls } = fakePool(baseHandler([
    ["get_core_nexus_agent_task_checkpoint", () => ({ rows: [{ result: checkpoint }] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/agent-tasks/${taskId}/checkpoint`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { checkpoint });
  assert.ok(sqlIncludes(calls, "get_core_nexus_agent_task_checkpoint"));
});

test("GET /projects/:id/agent-checkpoints lists attributed project checkpoints", async () => {
  const projectId = PROJECT_ID;
  const rows = [{ task_id: "99999999-9999-4999-8999-999999999999", display_name: "Agent B", checkpoint: { status: "paused" } }];
  const { pool, calls } = fakePool(baseHandler([
    ["list_core_nexus_project_agent_task_checkpoints", () => ({ rows })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${projectId}/agent-checkpoints`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { checkpoints: rows });
  assert.ok(sqlIncludes(calls, "list_core_nexus_project_agent_task_checkpoints"));
});

test("Core Nexus agent pairing creates a pending join request without a human auth user", async () => {
  const { createHash } = await import("node:crypto");
  const verify = verifyStub();
  const { pool, calls } = fakePool(baseHandler([
    ["redeem_core_nexus_agent_invitation", () => ({ rows: [{ result: "77777777-7777-4777-8777-777777777777" }] })],
  ]));
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/agent/pairing/redeem", {}, {
    code: "a".repeat(43), displayName: "Kortana", subjectType: "gateway", externalSubject: "kortana-primary"
  }), res);
  assert.equal(state.status, 202);
  assert.deepEqual(state.body, {
    requestId: "77777777-7777-4777-8777-777777777777",
    status: "pending_owner_approval"
  });
  assert.equal(verify.calls.length, 0);
  assert.ok(sqlIncludes(calls, "redeem_core_nexus_agent_invitation"));
  const redeemCall = calls.find((call) => call.text.includes("redeem_core_nexus_agent_invitation"));
  assert.ok(redeemCall);
  assert.equal(redeemCall.params[0], "66d34fba71f8f450f7e45598853e53bfc23bbd129027cbb131a2f4ffd7878cd0");
});

test("Core Nexus agent session validates a per-agent credential without human auth", async () => {
  const verify = verifyStub();
  const agentRow = {
    credential_id: "88888888-8888-4888-8888-888888888888",
    project_id: PROJECT_ID,
    participant_id: "33333333-3333-4333-8333-333333333333",
    display_name: "Kortana", role: "contributor",
    scopes: ["room.read", "room.message.write"], expires_at: "2027-01-11T00:00:00.000Z"
  };
  const { pool } = fakePool(baseHandler([
    ["FROM authenticate_core_nexus_agent", () => ({ rows: [agentRow] })],
  ]));
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/agent/session", {
    authorization: "Bearer cnx_agent_" + "b".repeat(43)
  }), res);
  assert.equal(state.status, 200);
  assert.equal((state.body as any).agent.displayName, "Kortana");
  assert.equal(verify.calls.length, 0);
});

test("owner approval issues a distinct one-time Core Nexus agent credential", async () => {
  const { createHash } = await import("node:crypto");
  let issueParams: unknown[] = [];
  const { pool, calls } = fakePool(baseHandler([
    ["review_core_nexus_room_join_request", () => ({ rows: [{ result: "33333333-3333-4333-8333-333333333333" }] })],
    ["issue_core_nexus_agent_credential", (_text, params) => {
      issueParams = params;
      return { rows: [{ result: "88888888-8888-4888-8888-888888888888" }] };
    }],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST",
    `/api/v1/projects/${PROJECT_ID}/room-join-requests/55555555-5555-4555-8555-555555555555/approve`,
    { authorization: "Bearer owner-jwt" }), res);
  assert.equal(state.status, 200);
  const body = state.body as any;
  assert.equal(body.status, "approved");
  assert.match(body.agentCredential, /^cnx_agent_[A-Za-z0-9_-]{43}$/);
  assert.equal(body.credentialDelivery, "shown_once_to_room_owner");
  assert.ok(sqlIncludes(calls, "issue_core_nexus_agent_credential"));
  assert.equal(issueParams[1], PROJECT_ID);
  assert.equal(issueParams[2], "55555555-5555-4555-8555-555555555555");
  assert.equal(issueParams[3], createHash("sha256").update(body.agentCredential).digest("hex"));
});

test("signup mounts under /auth without a bearer token", async () => {
  const secret = "test-secret-that-is-long-enough-123456";
  const { pool } = fakePool(baseHandler([
    ["FROM accounts WHERE email", () => ({ rows: [] })],
    ["INSERT INTO accounts", () => ({ rows: [{ id: "99999999-9999-4999-8999-999999999999", email: "a@example.com", plan: "free", status: "active" }] })],
  ]));
  const verify = verifyStub();
  const handler = createApiHandler({
    env: { ...TEST_ENV, AUTH_JWT_SECRET: secret },
    pool,
    verifyAccessTokenImpl: verify.impl,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/auth/signup", {}, {
    email: "a@example.com", password: "a-strong-password-1"
  }), res);
  assert.equal(state.status, 201);
  const body = state.body as any;
  assert.equal(body.account.email, "a@example.com");
  assert.equal(typeof body.accessToken, "string");
  assert.equal(typeof body.refreshToken, "string");
  assert.equal(body.recoveryCodes.length, 10);
  assert.equal(verify.calls.length, 0);
});

test("nested Vercel API dispatch restores the original route and preserves client query parameters", () => {
  assert.equal(
    resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=agent/session&cursor=abc"),
    "/api/v1/agent/session?cursor=abc"
  );
  assert.equal(
    resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=agent/session/"),
    "/api/v1/agent/session"
  );
  assert.equal(
    resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=projects/11111111-1111-4111-8111-111111111111/messages"),
    "/api/v1/projects/11111111-1111-4111-8111-111111111111/messages"
  );
});

test("nested Vercel API dispatch rejects missing, traversal, malformed, and oversized routes", () => {
  assert.equal(resolveApiDispatchUrl("/api/v1/dispatch"), null);
  assert.equal(resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=agent/../session"), null);
  assert.equal(resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=agent//session"), null);
  assert.equal(resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=agent"), null);
  assert.equal(resolveApiDispatchUrl("/api/v1/dispatch?__cnx_internal_route=" + "a".repeat(1025)), null);
});
