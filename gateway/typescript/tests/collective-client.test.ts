/**
 * Mock-server tests for CollectiveClient (hosted Collective API v1).
 * No live network: a loopback HTTP server answers with canned responses
 * shaped like server/src/api.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { CollectiveClient, GatewayError } from "../src/index.ts";

interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
}

const seen: Seen[] = [];
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PARTICIPANT_ID = "22222222-2222-4222-8222-222222222222";
const TASK_ID = "33333333-3333-4333-8333-333333333333";
const REQUEST_ID = "44444444-4444-4444-8444-444444444444";
const DELEGATION_ID = "55555555-5555-4555-8555-555555555555";
const SESSION_ID = "66666666-6666-4666-8666-666666666666";
const AGENT_CREDENTIAL = `cnx_agent_${"a".repeat(43)}`;
const INVITE_CODE = "b".repeat(43);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) });
  res.end(raw);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      resolve(text ? JSON.parse(text) : {});
    });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const body = ["POST", "PUT", "DELETE"].includes(req.method ?? "") ? await readBody(req) : undefined;
  seen.push({ method: req.method ?? "", path: url.pathname, auth: req.headers.authorization, body });
  const path = url.pathname;

  if (req.method === "GET" && path === "/api/v1/health") {
    return sendJson(res, 200, { status: "ok", service: "core-nexus-api", apiVersion: "1" });
  }
  if (req.method === "POST" && path === "/api/v1/auth/signin") {
    return sendJson(res, 200, { account: { id: "acct-1", email: "owner@example.com", plan: "free" }, accessToken: "access-1", refreshToken: "refresh-1", refreshExpiresAt: "2027-01-01T00:00:00Z" });
  }
  if (req.method === "POST" && path === "/api/v1/auth/refresh") {
    return sendJson(res, 200, { account: { id: "acct-1", email: "owner@example.com", plan: "free" }, accessToken: "access-2", refreshToken: "refresh-2", refreshExpiresAt: "2027-01-02T00:00:00Z" });
  }
  if (req.method === "POST" && path === "/api/v1/auth/signout") {
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === "POST" && path === "/api/v1/agent/pairing/redeem") {
    return sendJson(res, 202, { requestId: REQUEST_ID, status: "pending_owner_approval" });
  }
  if (req.method === "GET" && path === "/api/v1/agent/session") {
    if (req.headers.authorization !== `Bearer ${AGENT_CREDENTIAL}`) {
      return sendJson(res, 401, { error: { code: "AGENT_AUTH_REQUIRED", message: "A valid Core Nexus agent credential is required." } });
    }
    return sendJson(res, 200, {
      agent: {
        credentialId: "cred-1",
        projectId: PROJECT_ID,
        participantId: PARTICIPANT_ID,
        displayName: "Test Agent",
        role: "contributor",
        scopes: ["read", "write"],
        expiresAt: "2027-01-01T00:00:00Z",
      },
    });
  }
  if (req.method === "GET" && path === "/api/v1/agent/messages") {
    return sendJson(res, 200, {
      messages: [
        {
          id: "msg-1",
          project_id: PROJECT_ID,
          participant_id: PARTICIPANT_ID,
          kind: "agent",
          content: "Hello room",
          provenance: {},
          created_at: "2026-12-12T00:00:00Z",
        },
      ],
    });
  }
  if (req.method === "POST" && path === "/api/v1/agent/messages") {
    return sendJson(res, 201, { messageId: "msg-2" });
  }
  if (req.method === "GET" && path === "/api/v1/me") {
    return sendJson(res, 200, { participant: { id: PARTICIPANT_ID, display_name: "Owner" } });
  }
  if (req.method === "GET" && path === "/api/v1/projects") {
    return sendJson(res, 200, { projects: [{ id: PROJECT_ID, name: "Room", description: "", created_at: "2026-12-12T00:00:00Z" }] });
  }
  if (req.method === "POST" && path === "/api/v1/projects") {
    return sendJson(res, 201, { project: { id: PROJECT_ID, ...(body as Record<string, unknown>), created_at: "2026-12-12T00:00:00Z" } });
  }
  const projectMessages = path.match(/^\/api\/v1\/projects\/([^/]+)\/messages$/);
  if (projectMessages) {
    if (req.method === "GET") return sendJson(res, 200, { messages: [] });
    return sendJson(res, 201, { message: { id: "msg-3", project_id: projectMessages[1], ...(body as Record<string, unknown>), created_at: "2026-12-12T00:00:00Z" } });
  }
  const roomInvites = path.match(/^\/api\/v1\/projects\/([^/]+)\/room-invitations$/);
  if (roomInvites && req.method === "POST") {
    return sendJson(res, 201, {
      invitation: { id: "inv-1", projectId: roomInvites[1], role: "contributor", expiresAt: "2026-12-19T00:00:00Z" },
      code: INVITE_CODE,
      codeUsage: "Share this code only with intended agents.",
    });
  }
  const joinRequests = path.match(/^\/api\/v1\/projects\/([^/]+)\/room-join-requests$/);
  if (joinRequests && req.method === "GET") {
    return sendJson(res, 200, { requests: [{ id: REQUEST_ID, project_id: joinRequests[1], status: "pending" }] });
  }
  const review = path.match(/^\/api\/v1\/projects\/([^/]+)\/room-join-requests\/([^/]+)\/(approve|reject)$/);
  if (review && req.method === "POST") {
    const approve = review[3] === "approve";
    return sendJson(res, 200, {
      requestId: review[2],
      status: approve ? "approved" : "rejected",
      participantId: approve ? PARTICIPANT_ID : null,
      agentCredential: approve ? AGENT_CREDENTIAL : null,
      credentialExpiresAt: approve ? "2027-01-10T00:00:00Z" : null,
      credentialDelivery: approve ? "shown_once_to_room_owner" : null,
    });
  }
  const agentTasks = path.match(/^\/api\/v1\/projects\/([^/]+)\/agent-tasks$/);
  if (agentTasks) {
    if (req.method === "GET") {
      return sendJson(res, 200, { tasks: [{ id: TASK_ID, project_id: agentTasks[1], status: "queued" }] });
    }
    return sendJson(res, 201, { taskId: TASK_ID, status: "queued" });
  }
  const taskAction = path.match(/^\/api\/v1\/agent-tasks\/([^/]+)\/(claim|complete|fail|cancel)$/);
  if (taskAction && req.method === "POST") {
    const action = taskAction[2];
    if (action === "complete") {
      return sendJson(res, 200, { taskId: taskAction[1], completed: true, messageId: "msg-9" });
    }
    return sendJson(res, 200, { taskId: taskAction[1], [action === "claim" ? "claimed" : action === "fail" ? "failed" : "cancelled"]: true });
  }
  const checkpoint = path.match(/^\/api\/v1\/agent-tasks\/([^/]+)\/checkpoint$/);
  if (checkpoint) {
    if (req.method === "POST") return sendJson(res, 201, { checkpointId: "chk-1", taskId: checkpoint[1], saved: true });
    return sendJson(res, 200, { checkpoint: null });
  }
  const projectCheckpoints = path.match(/^\/api\/v1\/projects\/([^/]+)\/agent-checkpoints$/);
  if (projectCheckpoints && req.method === "GET") {
    return sendJson(res, 200, { checkpoints: [] });
  }
  const delegations = path.match(/^\/api\/v1\/projects\/([^/]+)\/delegations$/);
  if (delegations) {
    if (req.method === "GET") return sendJson(res, 200, { delegations: [] });
    return sendJson(res, 201, { delegation: { id: "del-1", project_id: delegations[1] } });
  }
  const delegationRevoke = path.match(/^\/api\/v1\/delegations\/([^/]+)\/revoke$/);
  if (delegationRevoke && req.method === "POST") {
    return sendJson(res, 200, { delegation: { id: delegationRevoke[1], revoked_at: "2026-12-12T00:00:00Z" }, revoked: true });
  }
  if (req.method === "GET" && path === `/api/v1/projects/${PROJECT_ID}/agent-grants`) {
    return sendJson(res, 200, { grants: [] });
  }
  if (req.method === "GET" && path === `/api/v1/projects/${PROJECT_ID}/members`) {
    return sendJson(res, 200, { members: [] });
  }
  if (req.method === "GET" && path === "/api/v1/invitations") {
    return sendJson(res, 200, { invitations: [] });
  }
  if (req.method === "POST" && path === "/api/v1/room-invitations/redeem") {
    return sendJson(res, 202, { requestId: REQUEST_ID, status: "pending_owner_approval" });
  }
  if (req.method === "GET" && path === `/api/v1/projects/${PROJECT_ID}/voice-sessions`) {
    return sendJson(res, 200, { sessions: [] });
  }
  if (req.method === "POST" && path === "/api/v1/voice/sessions") {
    return sendJson(res, 201, { session: { id: "vs-1", project_id: PROJECT_ID, created_at: "2026-12-12T00:00:00Z" } });
  }
  const consentMe = path.match(/^\/api\/v1\/voice\/sessions\/([^/]+)\/consents\/me$/);
  if (consentMe && req.method === "GET") {
    return sendJson(res, 200, {
      consent: {
        session_id: consentMe[1],
        participant_id: PARTICIPANT_ID,
        transcription: false,
        translation: false,
        synthesis: false,
        voice_preserving_dubbing: false,
        updated_at: null,
      },
    });
  }
  const consent = path.match(/^\/api\/v1\/voice\/sessions\/([^/]+)\/consents$/);
  if (consent && req.method === "PUT") {
    return sendJson(res, 200, {
      consent: { session_id: consent[1], participant_id: PARTICIPANT_ID, ...(body as Record<string, unknown>), updated_at: "2026-12-12T00:00:00Z" },
    });
  }
  return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
});

let baseUrl = "";
const OWNER = "owner-jwt-for-tests-only";

test.before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("mock server did not listen");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test.beforeEach(() => {
  seen.length = 0;
});

const agentClient = () => new CollectiveClient(baseUrl, { agentCredential: AGENT_CREDENTIAL });
const ownerClient = () => new CollectiveClient(baseUrl, { accessToken: OWNER });

test("health is public", async () => {
  const result = await new CollectiveClient(baseUrl).health();
  assert.equal(result.status, "ok");
  assert.equal(result.apiVersion, "1");
  assert.equal(seen.at(-1)?.auth, undefined);
});

test("agent credential format is validated", () => {
  assert.throws(
    () => new CollectiveClient(baseUrl, { agentCredential: "not-a-credential" }),
    /agentCredential must be a valid/,
  );
});

test("agent session uses the agent credential", async () => {
  const { agent } = await agentClient().agentSession();
  assert.equal(agent.projectId, PROJECT_ID);
  assert.equal(agent.displayName, "Test Agent");
  assert.equal(seen.at(-1)?.auth, `Bearer ${AGENT_CREDENTIAL}`);
});

test("agent session without a credential is a client error, not a request", async () => {
  await assert.rejects(() => new CollectiveClient(baseUrl).agentSession(), /agentCredential is required/);
});

test("agent session with a wrong credential maps the 401", async () => {
  const wrong = new CollectiveClient(baseUrl, { agentCredential: `cnx_agent_${"c".repeat(43)}` });
  await assert.rejects(
    wrong.agentSession(),
    (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.status, 401);
      assert.equal(error.code, "AGENT_AUTH_REQUIRED");
      return true;
    },
  );
});

test("agent messages list and post", async () => {
  const messages = await agentClient().listAgentMessages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].content, "Hello room");
  const posted = await agentClient().postAgentMessage("Reply from the test agent");
  assert.equal(posted.messageId, "msg-2");
  const last = seen.at(-1);
  assert.equal(last?.path, "/api/v1/agent/messages");
  assert.equal((last?.body as Record<string, unknown>).content, "Reply from the test agent");
});

test("agent message content is bounded client-side", async () => {
  await assert.rejects(() => agentClient().postAgentMessage(""), /content is required/);
  await assert.rejects(() => agentClient().postAgentMessage("x".repeat(100_001)), /content is required/);
});

test("agent pairing redeem returns a pending join request", async () => {
  const result = await new CollectiveClient(baseUrl).redeemAgentPairing({
    code: INVITE_CODE,
    displayName: "Test Agent",
    subjectType: "agent",
    externalSubject: "test-agent-1",
  });
  assert.equal(result.requestId, REQUEST_ID);
  assert.equal(result.status, "pending_owner_approval");
});

test("projects list and create use the owner token", async () => {
  const projects = await ownerClient().listProjects();
  assert.equal(projects[0].id, PROJECT_ID);
  assert.equal(seen.at(-1)?.auth, `Bearer ${OWNER}`);
  const created = await ownerClient().createProject("Room", "A test room");
  assert.equal(created.project.name, "Room");
});

test("project ids must be UUIDs", async () => {
  await assert.rejects(() => ownerClient().listProjectMessages("not-a-uuid"), /projectId must be a UUID/);
  await assert.rejects(() => ownerClient().listAgentTasks("not-a-uuid"), /projectId must be a UUID/);
});

test("owner methods require an access token", async () => {
  await assert.rejects(() => new CollectiveClient(baseUrl).listProjects(), /accessToken is required/);
});

test("room invitation create and join-request review", async () => {
  const created = await ownerClient().createRoomInvitation(PROJECT_ID, "contributor");
  assert.equal(created.code, INVITE_CODE);
  assert.equal(created.invitation.projectId, PROJECT_ID);

  const requests = await ownerClient().listJoinRequests(PROJECT_ID);
  assert.equal(requests[0].id, REQUEST_ID);

  const approved = await ownerClient().reviewJoinRequest(PROJECT_ID, REQUEST_ID, true);
  assert.equal(approved.status, "approved");
  assert.equal(approved.agentCredential, AGENT_CREDENTIAL);
  assert.equal(approved.credentialDelivery, "shown_once_to_room_owner");

  const rejected = await ownerClient().reviewJoinRequest(PROJECT_ID, REQUEST_ID, false);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.agentCredential, null);
});

test("agent task lifecycle: create, list, claim, complete", async () => {
  const created = await ownerClient().createAgentTask(PROJECT_ID, {
    requesterParticipantId: PARTICIPANT_ID,
    targetParticipantId: PARTICIPANT_ID,
    purpose: "Summarize the selected brief",
    input: "Only the selected context.",
  });
  assert.equal(created.taskId, TASK_ID);
  assert.equal(created.status, "queued");

  const tasks = await ownerClient().listAgentTasks(PROJECT_ID);
  assert.equal(tasks[0].status, "queued");

  const claimed = await ownerClient().claimTask(TASK_ID);
  assert.equal(claimed.claimed, true);

  const completed = await ownerClient().completeTask(TASK_ID, "Done: summary attached.");
  assert.equal(completed.completed, true);
  assert.equal(completed.messageId, "msg-9");
});

test("task fail and cancel", async () => {
  const failed = await ownerClient().failTask(TASK_ID, "provider_unavailable");
  assert.equal(failed.failed, true);
  const cancelled = await ownerClient().cancelTask(TASK_ID);
  assert.equal(cancelled.cancelled, true);
});

test("task input and failure codes are validated client-side", async () => {
  await assert.rejects(
    () =>
      ownerClient().createAgentTask(PROJECT_ID, {
        requesterParticipantId: PARTICIPANT_ID,
        targetParticipantId: PARTICIPANT_ID,
        purpose: "x",
        input: "x".repeat(4001),
      }),
    /input is required/,
  );
  await assert.rejects(() => ownerClient().failTask(TASK_ID, "bad code!"), /failureCode must be/);
});

test("task checkpoints save and read", async () => {
  const checkpoint = {
    completedWork: "Drafted the summary.",
    changedFiles: ["docs/summary.md"],
    testCommands: ["npm test"],
    unresolvedQuestions: [],
    risks: [],
    nextAction: "Post the summary to the room.",
    resumePrompt: "Continue from the drafted summary.",
    status: "paused" as const,
  };
  const saved = await ownerClient().saveTaskCheckpoint(TASK_ID, checkpoint);
  assert.equal(saved.saved, true);
  assert.equal(saved.checkpointId, "chk-1");
  const read = await ownerClient().getTaskCheckpoint(TASK_ID);
  assert.equal(read.checkpoint, null);
  const listed = await ownerClient().listProjectCheckpoints(PROJECT_ID);
  assert.deepEqual(listed, []);
});

test("checkpoint validation rejects bad status", async () => {
  await assert.rejects(
    () =>
      ownerClient().saveTaskCheckpoint(TASK_ID, {
        completedWork: "x",
        changedFiles: [],
        testCommands: [],
        unresolvedQuestions: [],
        risks: [],
        nextAction: "x",
        resumePrompt: "x",
        status: "done" as never,
      }),
    /checkpoint.status must be/,
  );
});

test("delegations create and revoke", async () => {
  const created = await ownerClient().createDelegation(PROJECT_ID, {
    subjectParticipantId: PARTICIPANT_ID,
    purpose: "Review the selected brief",
    allowedActions: ["contribute", "critique"],
    dataReferences: ["brief.md"],
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    consentReceipt: { grantedBy: "owner", at: "2026-12-12T00:00:00Z" },
  });
  assert.equal(created.delegation.id, "del-1");
  const revoked = await ownerClient().revokeDelegation(DELEGATION_ID);
  assert.equal(revoked.revoked, true);
});

test("delegation expiry beyond 30 days is rejected client-side", async () => {
  await assert.rejects(
    () =>
      ownerClient().createDelegation(PROJECT_ID, {
        subjectParticipantId: PARTICIPANT_ID,
        purpose: "x",
        allowedActions: ["contribute"],
        expiresAt: new Date(Date.now() + 31 * 86_400_000).toISOString(),
        consentReceipt: {},
      }),
    /expiresAt must be within the next 30 days/,
  );
});

test("voice sessions and consent records", async () => {
  const sessions = await ownerClient().listVoiceSessions(PROJECT_ID);
  assert.deepEqual(sessions, []);
  const created = await ownerClient().createVoiceSession(PROJECT_ID);
  assert.equal(created.session.id, "vs-1");
  const consent = await ownerClient().getMyVoiceConsent(SESSION_ID);
  assert.equal(consent.consent.transcription, false);
  const updated = await ownerClient().setVoiceConsent(
    SESSION_ID,
    PARTICIPANT_ID,
    { transcription: true, translation: false, synthesis: true, voicePreservingDubbing: false },
  );
  assert.equal(updated.consent.transcription, true);
});

test("voice-preserving dubbing requires synthesis consent", async () => {
  await assert.rejects(
    () =>
      ownerClient().setVoiceConsent(PROJECT_ID, PARTICIPANT_ID, {
        transcription: true,
        translation: false,
        synthesis: false,
        voicePreservingDubbing: true,
      }),
    /voice-preserving dubbing also requires synthesis/,
  );
});

test("remote http is rejected", () => {
  assert.throws(() => new CollectiveClient("http://api.example.com"), /remote URLs must use HTTPS/);
});

test("signIn/refreshSession/signOut manage the owner access token", async () => {
  const client = new CollectiveClient(baseUrl);
  const session = await client.signIn("owner@example.com", "correct horse battery");
  assert.equal(session.accessToken, "access-1");
  assert.equal(client.accessToken, "access-1");
  const rotated = await client.refreshSession(session.refreshToken);
  assert.equal(rotated.refreshToken, "refresh-2");
  assert.equal(client.accessToken, "access-2");
  await client.signOut(rotated.refreshToken);
  assert.equal(client.accessToken, undefined);
  const authCalls = seen.filter((c) => c.path.startsWith("/api/v1/auth/"));
  assert.deepEqual(authCalls.map((c) => c.path), ["/api/v1/auth/signin", "/api/v1/auth/refresh", "/api/v1/auth/signout"]);
  assert.equal(authCalls[0].auth, undefined);
});
