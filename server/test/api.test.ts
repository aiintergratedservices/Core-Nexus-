import test from "node:test";
import assert from "node:assert/strict";
import {
  bearerToken,
  createApiHandler,
  normalizeApiPath,
  validateCreateProject,
  validateVoiceConsent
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

test("voice consent retrieval is scoped to the authenticated participant", async () => {
  const consent = {
    session_id: "55555555-5555-4555-8555-555555555555",
    participant_id: "33333333-3333-4333-8333-333333333333",
    transcription: true,
    translation: false,
    synthesis: false,
    voice_preserving_dubbing: false,
    updated_at: "2026-12-11T00:00:00.000Z"
  };
  const filters: Array<[string, unknown]> = [];
  const query: any = {
    select: () => query,
    eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
    maybeSingle: async () => ({ data: consent, error: null })
  };
  const handler = createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        if (name === "ensure_core_nexus_participant") return { data: "33333333-3333-4333-8333-333333333333", error: null };
        throw new Error("Unexpected RPC");
      },
      from: (table: string) => {
        assert.equal(table, "voice_consents");
        return query;
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request(
    "GET",
    "/api/v1/voice/sessions/55555555-5555-4555-8555-555555555555/consents/me",
    { authorization: "Bearer user-jwt" }
  ), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { consent });
  assert.deepEqual(filters, [
    ["session_id", "55555555-5555-4555-8555-555555555555"],
    ["participant_id", "33333333-3333-4333-8333-333333333333"]
  ]);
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
