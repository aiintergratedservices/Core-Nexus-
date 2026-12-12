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
    project_id: "44444444-4444-4444-8444-444444444444",
    created_at: "2026-12-11T00:00:00.000Z",
    ended_at: null
  }];
  const query: any = {
    select: () => query,
    eq: () => query,
    is: () => query,
    order: async () => ({ data: rows, error: null })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        throw new Error("Unexpected RPC");
      },
      from: (table: string) => {
        assert.equal(table, "voice_sessions");
        return query;
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "GET",
    "/api/v1/projects/44444444-4444-4444-8444-444444444444/voice-sessions",
    { authorization: "Bearer user-jwt" }
  ), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { sessions: rows });
});


test("GET /voice/sessions/:id/consents/me returns only the authenticated participant's saved consent", async () => {
  const calls: string[] = [];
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
  const query: any = {
    select(columns: string) { calls.push("select:" + columns); return query; },
    eq(column: string, value: string) { calls.push("eq:" + column + ":" + value); return query; },
    maybeSingle: async () => ({ data: consent, error: null })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        calls.push("rpc:" + name);
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "ensure_core_nexus_participant") return { data: participantId, error: null };
        throw new Error("Unexpected RPC");
      },
      from: (table: string) => { assert.equal(table, "voice_consents"); return query; }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "GET",
    `/api/v1/voice/sessions/${sessionId}/consents/me`,
    { authorization: "Bearer user-jwt" }
  ), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { consent });
  assert.ok(calls.includes("eq:session_id:" + sessionId));
  assert.ok(calls.includes("eq:participant_id:" + participantId));
  assert.ok(calls.includes("rpc:ensure_core_nexus_participant"));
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
  let clientCreated = false;
  const handler = createApiHandler({
    env: {},
    createClientImpl: (() => { clientCreated = true; throw new Error("must not create client"); }) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/health"), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { status: "ok", service: "core-nexus-api", apiVersion: "1" });
  assert.equal(clientCreated, false);
  assert.equal(state.headers["Cache-Control"], "no-store");
});

test("a project member can register their existing local gateway as a room participant", async () => {
  const calls: string[] = [];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push(name + ":" + String(args?.p_gateway_id ?? ""));
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "register_core_nexus_gateway_participant") return { data: "33333333-3333-4333-8333-333333333333", error: null };
        throw new Error("Unexpected RPC");
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "POST",
    "/api/v1/projects/44444444-4444-4444-8444-444444444444/gateway-participants",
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
  assert.ok(calls.includes("register_core_nexus_gateway_participant:kortana-gateway"));
});

test("protected routes reject requests without a bearer token before creating a database client", async () => {
  let clientCreated = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => { clientCreated = true; throw new Error("must not create client"); }) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects"), res);
  assert.equal(state.status, 401);
  assert.equal((state.body as any).error.code, "AUTH_REQUIRED");
  assert.equal(clientCreated, false);
});

test("protected routes fail closed when Supabase is not configured", async () => {
  const handler = createApiHandler({ env: {}, createClientImpl: (() => { throw new Error("must not create client"); }) as any });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects", { authorization: "Bearer token-123" }), res);
  assert.equal(state.status, 503);
  assert.equal((state.body as any).error.code, "BACKEND_NOT_CONFIGURED");
});

test("RLS denials are returned as a sanitized forbidden response", async () => {
  const fakeClient = {
    auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
    rpc: async () => ({ data: "22222222-2222-4222-8222-222222222222", error: null }),
    from: () => ({
      insert: () => ({
        select: () => ({
          single: async () => ({ data: null, error: { code: "42501", message: "internal RLS details" } })
        })
      })
    })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => fakeClient) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/projects", { authorization: "Bearer user-jwt" }, { name: "Alpha" }), res);
  assert.equal(state.status, 403);
  assert.equal((state.body as any).error.code, "SCOPE_DENIED");
  assert.equal(JSON.stringify(state.body).includes("internal RLS details"), false);
});

test("agent invitations require an explicit owner-selected external subject", async () => {
  const rpcCalls: string[] = [];
  const fakeClient = {
    auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
    rpc: async (name: string) => { rpcCalls.push(name); return { data: "22222222-2222-4222-8222-222222222222", error: null }; },
    from: () => ({})
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => fakeClient) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/invitations/33333333-3333-4333-8333-333333333333/accept",
    { authorization: "Bearer user-jwt" }, { displayName: "My Agent", subjectType: "agent" }), res);
  assert.equal(state.status, 400);
  assert.equal((state.body as any).error.code, "INVALID_REQUEST");
  assert.equal(rpcCalls.includes("accept_core_nexus_invitation"), false);
  assert.ok(rpcCalls.includes("ensure_core_nexus_owner"));
});
test("invitees can list pending invitations through their authenticated scope", async () => {
  const calls: string[] = [];
  const query = {
    eq(column: string, value: string) { calls.push("eq:" + column + ":" + value); return this; },
    is(column: string, value: null) { calls.push("is:" + column + ":" + value); return this; },
    order(column: string) { calls.push("order:" + column); return this; },
    limit(value: number) { calls.push("limit:" + value); return Promise.resolve({ data: [], error: null }); }
  };
  const fakeClient = {
    auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
    rpc: async () => ({ data: "22222222-2222-4222-8222-222222222222", error: null }),
    from: (table: string) => { assert.equal(table, "project_invitations"); return { select: () => query }; }
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => fakeClient) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/invitations", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { invitations: [] });
  assert.ok(calls.includes("eq:invitee_auth_subject:11111111-1111-4111-8111-111111111111"));
  assert.ok(calls.includes("is:accepted_at:null"));
  assert.ok(calls.includes("is:revoked_at:null"));
});
test("API client forwards only the user's JWT and the public anon key", async () => {
  let received: any;
  const fakeClient = {
    auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
    rpc: async () => ({ data: "22222222-2222-4222-8222-222222222222", error: null }),
    from: () => ({
      select: () => ({
        is: () => ({
          order: () => ({
            limit: async () => ({ data: [], error: null })
          })
        })
      })
    })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key", SUPABASE_SERVICE_ROLE_KEY: "must-not-be-used" },
    createClientImpl: ((url: string, key: string, options: any) => {
      received = { url, key, options };
      return fakeClient;
    }) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.equal(received.key, "public-anon-key");
  assert.equal(received.options.global.headers.Authorization, "Bearer user-jwt");
  assert.equal(received.key === "must-not-be-used", false);
});

test("GET /me bootstraps and returns the authenticated human participant", async () => {
  const calls: string[] = [];
  const participant = {
    id: "33333333-3333-4333-8333-333333333333",
    display_name: "Owner A",
    subject_type: "human"
  };
  const query: any = {
    select(columns: string) { calls.push("select:" + columns); return this; },
    eq(column: string, value: string) { calls.push("eq:" + column + ":" + value); return this; },
    single: async () => ({ data: participant, error: null })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push("rpc:" + name);
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "ensure_core_nexus_participant") {
          assert.equal(args?.p_display_name, null);
          return { data: participant.id, error: null };
        }
        throw new Error("Unexpected RPC");
      },
      from: (table: string) => { assert.equal(table, "participants"); return query; }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/me", { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { participant });
  assert.ok(calls.includes("rpc:ensure_core_nexus_participant"));
  assert.ok(calls.includes("eq:id:" + participant.id));
});

test("requesters can queue a task only with explicit target and purpose fields", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const taskId = "66666666-6666-4666-8666-666666666666";
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "create_core_nexus_agent_task") return { data: taskId, error: null };
        throw new Error("Unexpected RPC");
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/projects/44444444-4444-4444-8444-444444444444/agent-tasks",
    { authorization: "Bearer user-jwt" }, {
      requesterParticipantId: "33333333-3333-4333-8333-333333333333",
      targetParticipantId: "55555555-5555-4555-8555-555555555555",
      purpose: "Contribute to this shared project",
      input: "Review the current proposal."
    }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { taskId, status: "queued" });
  const create = calls.find(call => call.name === "create_core_nexus_agent_task");
  assert.equal(create?.args?.p_target_participant_id, "55555555-5555-4555-8555-555555555555");
  assert.equal(create?.args?.p_input, "Review the current proposal.");
});

test("task completion is delegated to the owner-checked database function", async () => {
  const calls: string[] = [];
  const messageId = "77777777-7777-4777-8777-777777777777";
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push(name);
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "complete_core_nexus_agent_task") {
          assert.equal(args?.p_output, "A scoped agent contribution.");
          return { data: messageId, error: null };
        }
        throw new Error("Unexpected RPC");
      }
    })) as any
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
  assert.ok(calls.includes("complete_core_nexus_agent_task"));
});

test("task failure accepts only a short code, never exception text", async () => {
  let called = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "fail_core_nexus_agent_task") {
          called = true;
          assert.equal(args?.p_failure_code, "agent_unavailable");
          return { data: "66666666-6666-4666-8666-666666666666", error: null };
        }
        throw new Error("Unexpected RPC");
      }
    })) as any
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
  const calls: string[] = [];
  const grants = [{
    delegation_id: "88888888-8888-4888-8888-888888888888",
    subject_participant_id: "55555555-5555-4555-8555-555555555555",
    purpose: "Contribute to this shared project",
    allowed_actions: ["contribute"],
    expires_at: "2026-12-12T00:00:00.000Z",
    revoked_at: null
  }];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push(name);
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "list_core_nexus_project_agent_grants") {
          assert.equal(args?.p_project_id, "44444444-4444-4444-8444-444444444444");
          return { data: grants, error: null };
        }
        throw new Error("Unexpected RPC");
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects/44444444-4444-4444-8444-444444444444/agent-grants",
    { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { grants });
  assert.ok(calls.includes("list_core_nexus_project_agent_grants"));
});

test("project members can list the shared agent task queue", async () => {
  const taskRows = [{ id: "66666666-6666-4666-8666-666666666666", status: "queued" }];
  const query: any = {
    select() { return this; },
    eq(column: string, value: string) { assert.equal(column, "project_id"); assert.equal(value, "44444444-4444-4444-8444-444444444444"); return this; },
    order() { return this; },
    limit: async () => ({ data: taskRows, error: null })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async () => ({ data: "22222222-2222-4222-8222-222222222222", error: null }),
      from: (table: string) => { assert.equal(table, "agent_tasks"); return query; }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects/44444444-4444-4444-8444-444444444444/agent-tasks",
    { authorization: "Bearer user-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { tasks: taskRows });
});


test("room invitation creation returns a one-time code and stores only its SHA-256 hash", async () => {
  const { createHash } = await import("node:crypto");
  let rpcArgs: any;
  const invitationId = "66666666-6666-4666-8666-666666666666";
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: any) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        assert.equal(name, "create_core_nexus_room_invitation");
        rpcArgs = args;
        return { data: invitationId, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "POST",
    "/api/v1/projects/44444444-4444-4444-8444-444444444444/room-invitations",
    { authorization: "Bearer user-jwt" },
    { role: "contributor" }
  ), res);
  assert.equal(state.status, 201);
  const body = state.body as any;
  assert.equal(body.invitation.id, invitationId);
  assert.match(body.code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(rpcArgs.p_code_hash, createHash("sha256").update(body.code).digest("hex"));
  assert.equal(JSON.stringify(body).includes(rpcArgs.p_code_hash), false);
});

test("room invitation redemption hashes the code and creates only a pending approval request", async () => {
  const { createHash } = await import("node:crypto");
  const code = "A".repeat(43);
  const requestId = "77777777-7777-4777-8777-777777777777";
  let rpcArgs: any;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: any) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        assert.equal(name, "redeem_core_nexus_room_invitation");
        rpcArgs = args;
        return { data: requestId, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/room-invitations/redeem", { authorization: "Bearer owner-jwt" }, {
    code, displayName: "Gemini", subjectType: "agent", externalSubject: "gemini-agent-01"
  }), res);
  assert.equal(state.status, 202);
  assert.deepEqual(state.body, { requestId, status: "pending_owner_approval" });
  assert.equal(rpcArgs.p_code_hash, createHash("sha256").update(code).digest("hex"));
  assert.equal(rpcArgs.p_external_subject, "gemini-agent-01");
});

test("room invitation redemption rejects malformed codes and unsupported participant types", async () => {
  let rpcCalled = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        rpcCalled = true;
        return { data: null, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/room-invitations/redeem", { authorization: "Bearer owner-jwt" }, {
    code: "short", displayName: "Unknown", subjectType: "human", externalSubject: "human-01"
  }), res);
  assert.equal(state.status, 400);
  assert.equal(rpcCalled, false);
});

test("only the project owner can approve a pending room join request through the review RPC", async () => {
  const projectId = "44444444-4444-4444-8444-444444444444";
  const requestId = "77777777-7777-4777-8777-777777777777";
  const participantId = "88888888-8888-4888-8888-888888888888";
  const rpcCalls: Array<{ name: string; args?: any }> = [];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: any) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        rpcCalls.push({ name, args });
        if (name === "review_core_nexus_room_join_request") return { data: participantId, error: null };
        if (name === "issue_core_nexus_agent_credential") return { data: "99999999-9999-4999-8999-999999999999", error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${projectId}/room-join-requests/${requestId}/approve`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  const review = rpcCalls.find(call => call.name === "review_core_nexus_room_join_request");
  const issue = rpcCalls.find(call => call.name === "issue_core_nexus_agent_credential");
  assert.equal(review?.args.p_project_id, projectId);
  assert.equal(review?.args.p_request_id, requestId);
  assert.equal(review?.args.p_approve, true);
  assert.ok(issue, "approval must issue an individual credential");
  assert.equal(issue?.args.p_project_id, projectId);
  assert.equal(issue?.args.p_request_id, requestId);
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
  let rpcName = "";
  let rpcArgs: any;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: any) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        rpcName = name; rpcArgs = args;
        return { data: checkpointId, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${taskId}/checkpoint`, {
    authorization: "Bearer owner-jwt"
  }, { checkpoint }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { checkpointId, taskId, saved: true });
  assert.equal(rpcName, "save_core_nexus_agent_task_checkpoint");
  assert.deepEqual(rpcArgs.p_checkpoint, checkpoint);
});


test("GET /agent-tasks/:id/checkpoint returns the scoped checkpoint RPC result", async () => {
  const taskId = "99999999-9999-4999-8999-999999999999";
  const checkpoint = { taskId, checkpoint: { status: "paused", nextAction: "Resume review" } };
  let rpcName = "";
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        rpcName = name;
        return { data: checkpoint, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/agent-tasks/${taskId}/checkpoint`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { checkpoint });
  assert.equal(rpcName, "get_core_nexus_agent_task_checkpoint");
});

test("GET /projects/:id/agent-checkpoints lists attributed project checkpoints", async () => {
  const projectId = "44444444-4444-4444-8444-444444444444";
  const rows = [{ task_id: "99999999-9999-4999-8999-999999999999", display_name: "Agent B", checkpoint: { status: "paused" } }];
  let rpcName = "";
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        rpcName = name;
        return { data: rows, error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${projectId}/agent-checkpoints`, {
    authorization: "Bearer owner-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { checkpoints: rows });
  assert.equal(rpcName, "list_core_nexus_project_agent_task_checkpoints");
});


test("Core Nexus agent pairing creates a pending join request without a Supabase Auth user", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  let authCalled = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => { authCalled = true; return { data: { user: null }, error: null }; } },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push({ name, args });
        return { data: "77777777-7777-4777-8777-777777777777", error: null };
      }
    })) as any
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
  assert.equal(authCalled, false);
  assert.equal(calls[0].name, "redeem_core_nexus_agent_invitation");
  assert.equal(calls[0].args?.p_code_hash, "66d34fba71f8f450f7e45598853e53bfc23bbd129027cbb131a2f4ffd7878cd0");
});

test("Core Nexus agent session validates a per-agent credential without Supabase Auth", async () => {
  let authCalled = false;
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => { authCalled = true; return { data: { user: null }, error: null }; } },
      rpc: async (name: string) => {
        assert.equal(name, "authenticate_core_nexus_agent");
        return { data: [{
          credential_id: "88888888-8888-4888-8888-888888888888",
          project_id: "44444444-4444-4444-8444-444444444444",
          participant_id: "33333333-3333-4333-8333-333333333333",
          display_name: "Kortana", role: "contributor",
          scopes: ["room.read", "room.message.write"], expires_at: "2027-01-11T00:00:00.000Z"
        }], error: null };
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/agent/session", {
    authorization: "Bearer cnx_agent_" + "b".repeat(43)
  }), res);
  assert.equal(state.status, 200);
  assert.equal((state.body as any).agent.displayName, "Kortana");
  assert.equal(authCalled, false);
});


test("owner approval issues a distinct one-time Core Nexus agent credential", async () => {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "review_core_nexus_room_join_request") return { data: "33333333-3333-4333-8333-333333333333", error: null };
        if (name === "issue_core_nexus_agent_credential") return { data: "88888888-8888-4888-8888-888888888888", error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST",
    "/api/v1/projects/44444444-4444-4444-8444-444444444444/room-join-requests/55555555-5555-4555-8555-555555555555/approve",
    { authorization: "Bearer owner-jwt" }), res);
  assert.equal(state.status, 200);
  const body = state.body as any;
  assert.equal(body.status, "approved");
  assert.match(body.agentCredential, /^cnx_agent_[A-Za-z0-9_-]{43}$/);
  assert.equal(body.credentialDelivery, "shown_once_to_room_owner");
  const issue = calls.find(call => call.name === "issue_core_nexus_agent_credential");
  assert.equal(issue?.args?.p_project_id, "44444444-4444-4444-8444-444444444444");
  assert.equal(issue?.args?.p_request_id, "55555555-5555-4555-8555-555555555555");
  assert.equal(issue?.args?.p_token_hash, createHash("sha256").update(body.agentCredential).digest("hex"));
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
