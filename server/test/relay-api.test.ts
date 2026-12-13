import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createApiHandler } from "../src/api.js";

const AGENT_CREDENTIAL = `cnx_agent_${"A".repeat(43)}`;
const AGENT_TOKEN_HASH = createHash("sha256").update(AGENT_CREDENTIAL, "utf8").digest("hex");
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const PARTICIPANT_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "66666666-6666-4666-8666-666666666666";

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

function agentRow() {
  return {
    credential_id: "88888888-8888-4888-8888-888888888888",
    project_id: PROJECT_ID,
    participant_id: PARTICIPANT_ID,
    display_name: "Relay",
    role: "contributor",
    scopes: ["room.read", "room.message.write"],
    expires_at: "2027-01-11T00:00:00.000Z",
  };
}

function agentHandler(rpcImpl: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>) {
  let authCalled = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => { authCalled = true; return { data: { user: null }, error: null }; } },
      rpc: rpcImpl,
    })) as any,
  });
  return { handler, wasAuthCalled: () => authCalled };
}

test("GET /agent/tasks returns the calling agent's own open tasks", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const rows = [{
    id: TASK_ID, project_id: PROJECT_ID, purpose: "Draft a summary",
    input: "Summarize the room.", status: "queued", failure_code: null,
    expires_at: "2026-12-13T12:00:00.000Z", created_at: "2026-12-13T00:00:00.000Z",
    claimed_at: null, run_at: null,
  }];
  const { handler, wasAuthCalled } = agentHandler(async (name, args) => {
    calls.push({ name, args });
    if (name === "authenticate_core_nexus_agent") return { data: [agentRow()], error: null };
    if (name === "list_core_nexus_agent_tasks") return { data: rows, error: null };
    throw new Error(`Unexpected RPC ${name}`);
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/agent/tasks", {
    authorization: `Bearer ${AGENT_CREDENTIAL}`,
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { tasks: rows });
  assert.equal(wasAuthCalled(), false);
  const list = calls.find((call) => call.name === "list_core_nexus_agent_tasks");
  assert.equal(list?.args?.p_token_hash, AGENT_TOKEN_HASH);
});

test("GET /agent/tasks rejects a missing or malformed agent credential with 401", async () => {
  const { handler } = agentHandler(async () => { throw new Error("must not call RPC"); });
  const headerCases: Record<string, string>[] = [{}, { authorization: "Bearer not-a-credential" }, { authorization: "Bearer cnx_agent_short" }];
  for (const headers of headerCases) {
    const { state, res } = responseRecorder();
    await handler(request("GET", "/api/v1/agent/tasks", headers), res);
    assert.equal(state.status, 401);
    assert.equal((state.body as any).error.code, "AGENT_AUTH_REQUIRED");
  }
});

test("GET /agent/tasks maps a scope denial (42501) to 403 SCOPE_DENIED", async () => {
  const { handler } = agentHandler(async (name) => {
    if (name === "authenticate_core_nexus_agent") return { data: [agentRow()], error: null };
    if (name === "list_core_nexus_agent_tasks") return { data: null, error: { code: "42501" } };
    throw new Error(`Unexpected RPC ${name}`);
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/agent/tasks", {
    authorization: `Bearer ${AGENT_CREDENTIAL}`,
  }), res);
  assert.equal(state.status, 403);
  assert.equal((state.body as any).error.code, "SCOPE_DENIED");
});

test("POST /agent/relay/check-in records presence and returns a poll hint", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const { handler } = agentHandler(async (name, args) => {
    calls.push({ name, args });
    if (name === "authenticate_core_nexus_agent") return { data: [agentRow()], error: null };
    if (name === "record_core_nexus_agent_presence") return { data: "2026-12-13T12:15:00.000Z", error: null };
    throw new Error(`Unexpected RPC ${name}`);
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/agent/relay/check-in", {
    authorization: `Bearer ${AGENT_CREDENTIAL}`,
  }, { status: "idle", capabilities: { taskVisibility: true } }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, {
    presence: { status: "idle", leaseExpiresAt: "2026-12-13T12:15:00.000Z" },
    nextPollAfterSeconds: 300,
  });
  const checkIn = calls.find((call) => call.name === "record_core_nexus_agent_presence");
  assert.equal(checkIn?.args?.p_token_hash, AGENT_TOKEN_HASH);
  assert.equal(checkIn?.args?.p_status, "idle");
});

test("POST /agent/relay/check-in rejects an invalid presence status", async () => {
  const { handler } = agentHandler(async (name) => {
    if (name === "authenticate_core_nexus_agent") return { data: [agentRow()], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/agent/relay/check-in", {
    authorization: `Bearer ${AGENT_CREDENTIAL}`,
  }, { status: "always-online" }), res);
  assert.equal(state.status, 400);
});

test("GET /agent/messages passes the cursor through to the list RPC", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const { handler } = agentHandler(async (name, args) => {
    calls.push({ name, args });
    if (name === "authenticate_core_nexus_agent") return { data: [agentRow()], error: null };
    if (name === "list_core_nexus_agent_messages") return { data: [], error: null };
    throw new Error(`Unexpected RPC ${name}`);
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/agent/messages?afterCreatedAt=2026-12-13T00%3A00%3A00.000Z&afterId=11111111-1111-4111-8111-111111111111", {
    authorization: `Bearer ${AGENT_CREDENTIAL}`,
  }), res);
  assert.equal(state.status, 200);
  const list = calls.find((call) => call.name === "list_core_nexus_agent_messages");
  assert.equal(list?.args?.p_after_created_at, "2026-12-13T00:00:00.000Z");
  assert.equal(list?.args?.p_after_id, "11111111-1111-4111-8111-111111111111");
});

test("POST /projects/:id/agent-tasks passes an optional runAt through to the create RPC", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "create_core_nexus_agent_task") return { data: TASK_ID, error: null };
        throw new Error(`Unexpected RPC ${name}`);
      },
    })) as any,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/agent-tasks`, {
    authorization: "Bearer owner-jwt",
  }, {
    requesterParticipantId: "55555555-5555-4555-8555-555555555555",
    targetParticipantId: PARTICIPANT_ID,
    purpose: "Draft a summary",
    input: "Summarize the room.",
    runAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  }), res);
  assert.equal(state.status, 201);
  const create = calls.find((call) => call.name === "create_core_nexus_agent_task");
  assert.notEqual(create?.args?.p_run_at, undefined);
  assert.notEqual(create?.args?.p_run_at, null);
});

test("POST /projects/:id/agent-tasks rejects a runAt outside the expiry window", async () => {
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        throw new Error(`Unexpected RPC ${name}`);
      },
    })) as any,
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/agent-tasks`, {
    authorization: "Bearer owner-jwt",
  }, {
    requesterParticipantId: "55555555-5555-4555-8555-555555555555",
    targetParticipantId: PARTICIPANT_ID,
    purpose: "Draft a summary",
    input: "Summarize the room.",
    runAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
  }), res);
  assert.equal(state.status, 400);
});

test("GET /projects/:id/agent-presence returns owner-visible presence rows", async () => {
  const rows = [{
    participant_id: PARTICIPANT_ID, display_name: "Relay", status: "idle",
    capabilities: { taskVisibility: true },
    last_checkin_at: "2026-12-13T12:00:00.000Z",
    lease_expires_at: "2026-12-13T12:15:00.000Z",
  }];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "list_core_nexus_project_agent_presence") return { data: rows, error: null };
        throw new Error(`Unexpected RPC ${name}`);
      },
    })) as any,
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/agent-presence`, {
    authorization: "Bearer owner-jwt",
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { presence: rows });
});
