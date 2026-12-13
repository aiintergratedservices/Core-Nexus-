import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createApiHandler } from "../src/api.js";

// API-level two-owner isolation tests (mocked Supabase client, same harness
// as server/test/api.test.ts). These prove what the HTTP layer itself
// guarantees before the database is involved:
//
// - The handler never trusts a client-supplied owner/project identity: every
//   insert stamps the owner id returned by ensure_core_nexus_owner, and
//   every owner-checked action forwards only ids taken from the URL.
// - An agent credential can only ever act inside the project the database
//   derived from its hash: agent routes accept no project id from the
//   caller at all.
// - Cross-owner denials raised by RLS/RPCs (42501) always surface as a
//   sanitized 403 SCOPE_DENIED that leaks no database detail.
// - Guessed, revoked, malformed, and wrong-kind credentials are rejected
//   before any room data is touched.
//
// The database half of the same scenario (real RLS/RPC enforcement with
// owner A vs owner B) lives in supabase/tests/two_owner_isolation.sql and
// runs in supabase-security-ci.yml. Live execution against the deployed
// backend is documented in docs/TWO-OWNER-E2E.md and is blocked on a deploy.

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "44444444-4444-4444-8444-444444444444";
const PROJECT_B = "55555555-5555-4555-8555-555555555555";
const TASK_ID = "66666666-6666-4666-8666-666666666666";
const REQUEST_ID = "77777777-7777-4777-8777-777777777777";
const PARTICIPANT_A = "33333333-3333-4333-8333-333333333333";
const PARTICIPANT_B = "88888888-8888-4888-8888-888888888888";
const AGENT_TOKEN_A = "cnx_agent_" + "a".repeat(43);

const ENV = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" };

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

function ownerClient(ownerId: string, hooks: {
  rpc?: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  from?: (table: string) => any;
} = {}) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: ownerId === OWNER_A ? OWNER_A : OWNER_B } }, error: null }) },
    rpc: async (name: string, args?: Record<string, unknown>) => {
      if (name === "ensure_core_nexus_owner") return { data: ownerId, error: null };
      if (hooks.rpc) return hooks.rpc(name, args);
      throw new Error("Unexpected RPC " + name);
    },
    from: hooks.from ?? (() => { throw new Error("Unexpected table access"); })
  };
}

test("project creation stamps the authenticated owner id, never a client-supplied owner", async () => {
  let inserted: any;
  const query: any = {
    insert: (row: any) => { inserted = row; return query; },
    select: () => query,
    single: async () => ({ data: { ...inserted, id: PROJECT_A }, error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, { from: () => query })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/projects", { authorization: "Bearer owner-b-jwt" }, {
    name: "Hijack attempt", owner_id: OWNER_A, ownerId: OWNER_A
  }), res);
  assert.equal(state.status, 201);
  assert.equal(inserted.owner_id, OWNER_B);
  assert.equal(inserted.name, "Hijack attempt");
});

test("delegation creation stamps the authenticated owner id, never a client-supplied owner", async () => {
  let inserted: any;
  const query: any = {
    insert: (row: any) => { inserted = row; return query; },
    select: () => query,
    single: async () => ({ data: { ...inserted, id: "99999999-9999-4999-8999-999999999999" }, error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, { from: () => query })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_A}/delegations`, { authorization: "Bearer owner-b-jwt" }, {
    subjectParticipantId: PARTICIPANT_A,
    purpose: "Take over owner A project",
    allowedActions: ["contribute"],
    dataReferences: ["selected-project-context"],
    providerAllowlist: [],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    consentReceipt: { approvedBy: "owner-b" },
    owner_id: OWNER_A,
    ownerId: OWNER_A
  }), res);
  assert.equal(state.status, 201);
  assert.equal(inserted.owner_id, OWNER_B);
  assert.equal(inserted.project_id, PROJECT_A);
});

test("voice session creation stamps the authenticated owner id as creator", async () => {
  let inserted: any;
  const query: any = {
    insert: (row: any) => { inserted = row; return query; },
    select: () => query,
    single: async () => ({ data: { ...inserted, id: "99999999-9999-4999-8999-999999999999" }, error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, { from: () => query })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", "/api/v1/voice/sessions", { authorization: "Bearer owner-b-jwt" }, {
    projectId: PROJECT_A, created_by: OWNER_A, createdBy: OWNER_A
  }), res);
  assert.equal(state.status, 201);
  assert.equal(inserted.created_by, OWNER_B);
  assert.equal(inserted.project_id, PROJECT_A);
});

test("cross-owner reads surface as empty lists, never an existence error", async () => {
  const query: any = {
    select: () => query,
    eq: () => query,
    is: () => query,
    order: () => query,
    limit: async () => ({ data: [], error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, { from: () => query })) as any
  });
  const guessed = "99999999-9999-4999-8999-999999999999";
  for (const url of [
    `/api/v1/projects/${guessed}/messages`,
    `/api/v1/projects/${guessed}/agent-tasks`,
    `/api/v1/projects/${guessed}/delegations`
  ]) {
    const { state, res } = responseRecorder();
    await handler(request("GET", url, { authorization: "Bearer owner-b-jwt" }), res);
    assert.equal(state.status, 200, url);
    assert.deepEqual(Object.values(state.body as Record<string, unknown>), [[]], url);
  }
});

test("RLS denial on owner routes maps to a sanitized 403 with no database detail", async () => {
  const denied = { code: "42501", message: "internal RLS details" };
  // Thenable chain stub: every terminal await resolves to the denial, while
  // mid-chain calls keep returning the stub (GET /members ends its chain
  // with .is(), GET /projects with .limit()).
  const query: any = {
    select: () => query, eq: () => query, is: () => query, order: () => query,
    limit: async () => ({ data: null, error: denied }),
    single: async () => ({ data: null, error: denied }),
    maybeSingle: async () => ({ data: null, error: denied }),
    insert: () => query, update: () => query, delete: () => query, upsert: () => query,
    then: (resolve: (value: unknown) => void) => resolve({ data: null, error: denied })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, {
      rpc: async () => ({ data: null, error: denied }),
      from: () => query
    })) as any
  });
  const checkpoint = {
    completedWork: "Reviewed the API contract.",
    changedFiles: ["server/src/api.ts"],
    artifactRef: "",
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
  const cases: Array<{ method: string; url: string; body?: unknown }> = [
    { method: "GET", url: `/api/v1/projects/${PROJECT_A}/messages` },
    { method: "GET", url: `/api/v1/projects/${PROJECT_A}/delegations` },
    { method: "GET", url: `/api/v1/projects/${PROJECT_A}/agent-tasks` },
    { method: "GET", url: `/api/v1/projects/${PROJECT_A}/agent-checkpoints` },
    { method: "GET", url: `/api/v1/projects/${PROJECT_A}/members` },
    { method: "POST", url: `/api/v1/projects/${PROJECT_A}/agent-tasks`, body: {
      requesterParticipantId: PARTICIPANT_B, targetParticipantId: PARTICIPANT_A,
      purpose: "Contribute to this shared project", input: "Review the proposal."
    } },
    { method: "POST", url: `/api/v1/agent-tasks/${TASK_ID}/claim` },
    { method: "POST", url: `/api/v1/agent-tasks/${TASK_ID}/complete`, body: { output: "Done." } },
    { method: "POST", url: `/api/v1/agent-tasks/${TASK_ID}/fail`, body: { failureCode: "agent_unavailable" } },
    { method: "POST", url: `/api/v1/agent-tasks/${TASK_ID}/cancel` },
    { method: "POST", url: `/api/v1/agent-tasks/${TASK_ID}/checkpoint`, body: { checkpoint } },
    { method: "POST", url: `/api/v1/projects/${PROJECT_A}/room-join-requests/${REQUEST_ID}/approve` },
    { method: "POST", url: `/api/v1/projects/${PROJECT_A}/agent-credentials/${REQUEST_ID}/revoke` },
    { method: "POST", url: `/api/v1/projects/${PROJECT_A}/room-invitations/${REQUEST_ID}/revoke` },
    { method: "POST", url: `/api/v1/invitations/${REQUEST_ID}/accept`, body: {
      displayName: "Owner B", subjectType: "human"
    } }
  ];
  for (const { method, url, body } of cases) {
    const { state, res } = responseRecorder();
    await handler(request(method, url, { authorization: "Bearer owner-b-jwt" }, body), res);
    assert.equal(state.status, 403, `${method} ${url}`);
    assert.equal((state.body as any).error.code, "SCOPE_DENIED", `${method} ${url}`);
    assert.equal(JSON.stringify(state.body).includes("internal RLS details"), false, `${method} ${url}`);
  }
});

test("agent message routes accept no project id from the caller", async () => {
  const agentRow = {
    credential_id: "88888888-8888-4888-8888-888888888888",
    project_id: PROJECT_A,
    participant_id: PARTICIPANT_A,
    display_name: "Owner A Agent",
    role: "contributor",
    scopes: ["room.read", "room.message.write"],
    expires_at: "2027-01-11T00:00:00.000Z"
  };
  const rpcCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        if (name === "authenticate_core_nexus_agent") return { data: [agentRow], error: null };
        if (name === "list_core_nexus_agent_messages") return { data: [{
          id: "77777777-7777-4777-8777-777777777777", project_id: PROJECT_A,
          participant_id: PARTICIPANT_A, kind: "agent", content: "Hello", provenance: {},
          created_at: "2026-12-12T00:00:00.000Z"
        }], error: null };
        if (name === "post_core_nexus_agent_message") return { data: "77777777-7777-4777-8777-777777777777", error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const expectedHash = createHash("sha256").update(AGENT_TOKEN_A, "utf8").digest("hex");

  const list = responseRecorder();
  await handler(request("GET", "/api/v1/agent/messages", { authorization: `Bearer ${AGENT_TOKEN_A}` }), list.res);
  assert.equal(list.state.status, 200);
  assert.deepEqual((list.state.body as any).messages.map((m: any) => m.project_id), [PROJECT_A]);

  const post = responseRecorder();
  await handler(request("POST", "/api/v1/agent/messages", { authorization: `Bearer ${AGENT_TOKEN_A}` }, {
    content: "Posting as A agent", project_id: PROJECT_B, projectId: PROJECT_B
  }), post.res);
  assert.equal(post.state.status, 201);
  const postCall = rpcCalls.find(call => call.name === "post_core_nexus_agent_message");
  assert.deepEqual(Object.keys(postCall?.args ?? {}).sort(), ["p_content", "p_token_hash"]);
  assert.equal(postCall?.args?.p_token_hash, expectedHash);
  assert.equal(JSON.stringify(postCall?.args).includes(PROJECT_B), false);
  assert.equal(rpcCalls.filter(call => call.name === "list_core_nexus_agent_messages").length, 1);
});

test("guessed, revoked, and wrong-format agent credentials are rejected before any room access", async () => {
  let clientCreated = false;
  let listCalled = false;
  let postCalled = false;
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => {
      clientCreated = true;
      return {
        auth: { getUser: async () => ({ data: { user: null }, error: null }) },
        rpc: async (name: string) => {
          if (name === "authenticate_core_nexus_agent") return { data: [], error: null };
          if (name === "list_core_nexus_agent_messages") { listCalled = true; return { data: [], error: null }; }
          if (name === "post_core_nexus_agent_message") { postCalled = true; return { data: null, error: null }; }
          throw new Error("Unexpected RPC " + name);
        }
      };
    }) as any
  });

  // Well-formed but unknown credential: authentication finds no live row.
  const guessed = responseRecorder();
  await handler(request("GET", "/api/v1/agent/session", {
    authorization: "Bearer cnx_agent_" + "z".repeat(43)
  }), guessed.res);
  assert.equal(guessed.state.status, 401);
  assert.equal((guessed.state.body as any).error.code, "INVALID_AGENT_CREDENTIAL");
  assert.equal(listCalled, false);

  // Revoked credential posting: session validation fails before the post RPC.
  const revoked = responseRecorder();
  await handler(request("POST", "/api/v1/agent/messages", {
    authorization: `Bearer ${AGENT_TOKEN_A}`
  }, { content: "Revoked must not post" }), revoked.res);
  assert.equal(revoked.state.status, 401);
  assert.equal((revoked.state.body as any).error.code, "INVALID_AGENT_CREDENTIAL");
  assert.equal(postCalled, false);

  // Wrong-kind and malformed credentials never reach the database at all.
  for (const bad of [
    "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "Bearer cnx_agent_short",
    "Bearer cnx_agent_" + "a".repeat(42),
    "Bearer cnx_agent_" + "a".repeat(44)
  ]) {
    clientCreated = false;
    const { state, res } = responseRecorder();
    await handler(request("GET", "/api/v1/agent/session", { authorization: bad }), res);
    assert.equal(state.status, 401, bad);
    assert.equal((state.body as any).error.code, "AGENT_AUTH_REQUIRED", bad);
    assert.equal(clientCreated, false, bad);
  }
  clientCreated = false;
  const missing = responseRecorder();
  await handler(request("GET", "/api/v1/agent/session"), missing.res);
  assert.equal(missing.state.status, 401);
  assert.equal(clientCreated, false);
});

test("rejecting a join request issues no credential", async () => {
  const rpcCalls: string[] = [];
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_A, {
      rpc: async (name: string) => {
        rpcCalls.push(name);
        if (name === "review_core_nexus_room_join_request") return { data: PARTICIPANT_B, error: null };
        if (name === "issue_core_nexus_agent_credential") return { data: "99999999-9999-4999-8999-999999999999", error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_A}/room-join-requests/${REQUEST_ID}/reject`, {
    authorization: "Bearer owner-a-jwt"
  }), res);
  assert.equal(state.status, 200);
  assert.equal((state.body as any).status, "rejected");
  assert.equal((state.body as any).agentCredential, null);
  assert.equal(rpcCalls.includes("issue_core_nexus_agent_credential"), false);
});

test("approval binds the credential to the URL project and request, ignoring body ids", async () => {
  const rpcCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_A, {
      rpc: async (name: string, args?: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        if (name === "review_core_nexus_room_join_request") return { data: PARTICIPANT_B, error: null };
        if (name === "issue_core_nexus_agent_credential") return { data: "99999999-9999-4999-8999-999999999999", error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_A}/room-join-requests/${REQUEST_ID}/approve`, {
    authorization: "Bearer owner-a-jwt"
  }, { projectId: PROJECT_B, requestId: "00000000-0000-4000-8000-000000000000" }), res);
  assert.equal(state.status, 200);
  const review = rpcCalls.find(call => call.name === "review_core_nexus_room_join_request");
  const issue = rpcCalls.find(call => call.name === "issue_core_nexus_agent_credential");
  assert.equal(review?.args?.p_project_id, PROJECT_A);
  assert.equal(review?.args?.p_request_id, REQUEST_ID);
  assert.equal(issue?.args?.p_project_id, PROJECT_A);
  assert.equal(issue?.args?.p_request_id, REQUEST_ID);
  assert.equal(JSON.stringify(review?.args).includes(PROJECT_B), false);
});

test("invitation accept forwards only the URL invitation id and caller-chosen labels", async () => {
  let rpcArgs: any;
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, {
      rpc: async (name: string, args?: Record<string, unknown>) => {
        if (name === "accept_core_nexus_invitation") {
          rpcArgs = args;
          return { data: PARTICIPANT_B, error: null };
        }
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/invitations/${REQUEST_ID}/accept`, {
    authorization: "Bearer owner-b-jwt"
  }, {
    displayName: "Owner B Agent", subjectType: "agent", externalSubject: "owner-b-agent-1",
    inviteeAuthSubject: OWNER_A, invitee_auth_subject: OWNER_A
  }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(Object.keys(rpcArgs).sort(), [
    "p_display_name", "p_external_subject", "p_invitation_id", "p_subject_type"
  ]);
  assert.equal(rpcArgs.p_invitation_id, REQUEST_ID);
  assert.equal(JSON.stringify(rpcArgs).includes(OWNER_A), false);
});

test("member list redacts human external subjects but keeps agent identities", async () => {
  const rows = [
    { project_id: PROJECT_A, participant_id: PARTICIPANT_A, role: "contributor", created_at: "2026-12-12T00:00:00.000Z", revoked_at: null,
      participants: { id: PARTICIPANT_A, subject_type: "human", display_name: "Owner A", external_subject: OWNER_A } },
    { project_id: PROJECT_A, participant_id: PARTICIPANT_B, role: "contributor", created_at: "2026-12-12T00:00:00.000Z", revoked_at: null,
      participants: { id: PARTICIPANT_B, subject_type: "agent", display_name: "Owner B Agent", external_subject: "owner-b-agent-1" } }
  ];
  // GET /members ends its chain with .is(), which the handler awaits
  // directly, so the stub resolves the rows there.
  const memberQuery: any = {
    select: () => memberQuery,
    eq: () => memberQuery,
    is: () => Promise.resolve({ data: rows, error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_A, { from: () => memberQuery })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_A}/members`, { authorization: "Bearer owner-a-jwt" }), res);
  assert.equal(state.status, 200);
  const members = (state.body as any).members;
  assert.equal(members[0].participants.external_subject, null);
  assert.equal(members[1].participants.external_subject, "owner-b-agent-1");
});

test("task lifecycle RPCs receive only the URL task id, never body-supplied identities", async () => {
  const rpcCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, {
      rpc: async (name: string, args?: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        if (name === "claim_core_nexus_agent_task") return { data: TASK_ID, error: null };
        if (name === "complete_core_nexus_agent_task") return { data: "77777777-7777-4777-8777-777777777777", error: null };
        if (name === "fail_core_nexus_agent_task") return { data: TASK_ID, error: null };
        if (name === "cancel_core_nexus_agent_task") return { data: TASK_ID, error: null };
        throw new Error("Unexpected RPC " + name);
      }
    })) as any
  });
  const spoof = {
    requesterParticipantId: PARTICIPANT_A, targetParticipantId: PARTICIPANT_A,
    projectId: PROJECT_A, ownerId: OWNER_A
  };
  const claim = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${TASK_ID}/claim`, { authorization: "Bearer owner-b-jwt" }, spoof), claim.res);
  assert.equal(claim.state.status, 200);
  const complete = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${TASK_ID}/complete`, { authorization: "Bearer owner-b-jwt" }, { ...spoof, output: "Done." }), complete.res);
  assert.equal(complete.state.status, 200);
  const fail = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${TASK_ID}/fail`, { authorization: "Bearer owner-b-jwt" }, { ...spoof, failureCode: "agent_unavailable" }), fail.res);
  assert.equal(fail.state.status, 200);
  const cancel = responseRecorder();
  await handler(request("POST", `/api/v1/agent-tasks/${TASK_ID}/cancel`, { authorization: "Bearer owner-b-jwt" }, spoof), cancel.res);
  assert.equal(cancel.state.status, 200);
  for (const call of rpcCalls) {
    assert.deepEqual(Object.keys(call.args ?? {}).sort(), call.name === "complete_core_nexus_agent_task"
      ? ["p_output", "p_task_id"]
      : call.name === "fail_core_nexus_agent_task"
        ? ["p_failure_code", "p_task_id"]
        : ["p_task_id"], call.name);
    assert.equal(JSON.stringify(call.args).includes(PROJECT_A), false, call.name);
    assert.equal(JSON.stringify(call.args).includes(PARTICIPANT_A), false, call.name);
    assert.equal(JSON.stringify(call.args).includes(OWNER_A), false, call.name);
  }
});

test("voice consent lookup is always scoped to the caller's own participant", async () => {
  const calls: string[] = [];
  const query: any = {
    select: () => query,
    eq: (column: string, value: string) => { calls.push("eq:" + column + ":" + value); return query; },
    maybeSingle: async () => ({ data: null, error: null })
  };
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, {
      rpc: async (name: string) => {
        if (name === "ensure_core_nexus_participant") return { data: PARTICIPANT_B, error: null };
        throw new Error("Unexpected RPC " + name);
      },
      from: (table: string) => { assert.equal(table, "voice_consents"); return query; }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/voice/sessions/55555555-5555-4555-8555-555555555555/consents/me", {
    authorization: "Bearer owner-b-jwt"
  }, { participantId: PARTICIPANT_A }), res);
  assert.equal(state.status, 200);
  assert.ok(calls.includes("eq:participant_id:" + PARTICIPANT_B));
  assert.equal(calls.includes("eq:participant_id:" + PARTICIPANT_A), false);
});

test("non-UUID ids in the path never reach the database", async () => {
  const calls: string[] = [];
  const handler = createApiHandler({
    env: ENV,
    createClientImpl: (() => ownerClient(OWNER_B, {
      from: (table: string) => { calls.push("from:" + table); throw new Error("must not query"); }
    })) as any
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", "/api/v1/projects/not-a-uuid/messages", { authorization: "Bearer owner-b-jwt" }), res);
  assert.equal(state.status, 404);
  assert.equal((state.body as any).error.code, "NOT_FOUND");
  assert.deepEqual(calls, []);
  const claim = responseRecorder();
  await handler(request("POST", "/api/v1/agent-tasks/not-a-uuid/claim", { authorization: "Bearer owner-b-jwt" }), claim.res);
  assert.equal(claim.state.status, 404);
  assert.deepEqual(calls, []);
});
