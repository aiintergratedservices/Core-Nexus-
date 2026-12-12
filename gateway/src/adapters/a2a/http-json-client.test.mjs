import test from "node:test";
import assert from "node:assert/strict";
import { A2AHttpJsonClient, getA2AAgentCardUrl, A2A_HTTP_JSON_VERSION } from "./http-json-client.mjs";

const card = {
  name: "Example Research Agent",
  description: "A test agent",
  version: "1.2.3",
  supportedInterfaces: [
    { url: "https://agent.example.test/a2a/v1", protocolBinding: "HTTP+JSON", protocolVersion: "1.0", tenant: "tenant-a" }
  ],
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [{ id: "research", name: "Research", description: "Research selected context", tags: ["research"] }]
};

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "content-type": "application/a2a+json" }
});

test("builds the standard A2A Agent Card discovery URI", () => {
  assert.equal(getA2AAgentCardUrl("https://agent.example.test"), "https://agent.example.test/.well-known/agent-card.json");
  assert.throws(() => getA2AAgentCardUrl("http://agent.example.test"), /HTTPS/);
});

test("discovers an A2A 1.0 HTTP+JSON interface and sends a scoped text message", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (init.method === "GET") return jsonResponse(card);
    return jsonResponse({ task: { id: "task-123", status: { state: "TASK_STATE_COMPLETED" } } });
  };
  const client = await A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", { fetchImpl });
  const result = await client.sendMessage("Only the owner's selected task text.");
  assert.equal(result.task.id, "task-123");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://agent.example.test/.well-known/agent-card.json");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[1].url, "https://agent.example.test/a2a/v1/message:send");
  assert.equal(calls[1].init.headers["A2A-Version"], A2A_HTTP_JSON_VERSION);
  assert.equal(calls[1].init.headers["content-type"], "application/a2a+json");
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.tenant, "tenant-a");
  assert.equal(body.message.role, "ROLE_USER");
  assert.equal(body.message.parts[0].text, "Only the owner's selected task text.");
  assert.ok(body.message.messageId);
});

test("sends an owner-configured authorization value without following redirects", async () => {
  let captured;
  const client = new A2AHttpJsonClient({
    agentCard: { ...card, security: [{ bearerAuth: [] }] },
    authorization: "Bearer short-lived-owner-approved-token",
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return jsonResponse({ task: { id: "t1" } });
    }
  });
  await client.sendMessage("hello");
  assert.equal(captured.init.headers.authorization, "Bearer short-lived-owner-approved-token");
  assert.equal(captured.init.redirect, "error");
  assert.equal(captured.init.headers["A2A-Version"], "1.0");
});

test("gets and cancels tasks through the A2A REST binding", async () => {
  const calls = [];
  const client = new A2AHttpJsonClient({
    agentCard: card,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ task: { id: "task-123" } });
    }
  });
  await client.getTask("task-123", { historyLength: 3 });
  await client.cancelTask("task-123");
  assert.equal(calls[0].url, "https://agent.example.test/a2a/v1/tasks/task-123?historyLength=3&tenant=tenant-a");
  assert.equal(calls[1].url, "https://agent.example.test/a2a/v1/tasks/task-123:cancel");
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body), { tenant: "tenant-a" });
});

test("rejects insecure, private, cross-origin, unsupported, and unverified signed cards", async () => {
  assert.throws(() => new A2AHttpJsonClient({ agentCard: card, selectedInterface: { ...card.supportedInterfaces[0], url: "http://agent.example.test/a2a" } }), /HTTPS/);
  assert.throws(() => new A2AHttpJsonClient({ agentCard: card, selectedInterface: { ...card.supportedInterfaces[0], url: "https://127.0.0.1/a2a" } }), /Private IP/);
  assert.throws(() => new A2AHttpJsonClient({ agentCard: card, selectedInterface: { ...card.supportedInterfaces[0], url: "https://[::ffff:7f00:1]/a2a" } }), /Private IPv6/);
  assert.throws(() => new A2AHttpJsonClient({ agentCard: card, selectedInterface: { ...card.supportedInterfaces[0], url: "https://agent.example.test/a2a?token=secret" } }), /query parameters/);
  const fetchImpl = async () => jsonResponse(card);
  const crossOriginCard = { ...card, supportedInterfaces: [{ ...card.supportedInterfaces[0], url: "https://other.example.test/a2a" }] };
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse(crossOriginCard)
  }), /origin differs/);
  const oldBindingCard = { ...card, supportedInterfaces: [{ ...card.supportedInterfaces[0], protocolBinding: "JSONRPC" }] };
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse(oldBindingCard)
  }), /supported A2A 1.0 HTTP\+JSON/);
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse({ ...card, signatures: [{ protected: "x", signature: "x" }] })
  }), /signature verifier/);
});

test("requires an explicit authentication value when the Agent Card declares security", () => {
  assert.throws(() => new A2AHttpJsonClient({
    agentCard: { ...card, security: [{ bearerAuth: [] }] },
    fetchImpl: async () => jsonResponse({})
  }), /authentication requirements/);
});

test("enforces text mode, input bounds, response bounds, and task identifiers", async () => {
  const client = new A2AHttpJsonClient({
    agentCard: card,
    maxResponseBytes: 1024,
    fetchImpl: async () => jsonResponse({ task: { id: "x", padding: "z".repeat(2000) } })
  });
  await assert.rejects(client.sendMessage("x".repeat(65 * 1024)), /64 KiB/);
  await assert.rejects(client.sendMessage("hello"), /size limit/);
  await assert.rejects(client.getTask(" "), /taskId/);
  const noText = new A2AHttpJsonClient({
    agentCard: { ...card, defaultInputModes: ["application/json"] },
    fetchImpl: async () => jsonResponse({ task: { id: "x" } })
  });
  await assert.rejects(noText.sendMessage("hello"), /text\/plain/);
});

test("allows explicit loopback HTTP development only when opted in", async () => {
  const localCard = {
    ...card,
    supportedInterfaces: [{ ...card.supportedInterfaces[0], url: "http://127.0.0.1:4321/a2a", tenant: undefined }]
  };
  await assert.rejects(A2AHttpJsonClient.discover("http://127.0.0.1:4321/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse(localCard)
  }), /Loopback/);
  await assert.rejects(A2AHttpJsonClient.discover("https://127.0.0.1/.well-known/agent-card.json", {
    allowLoopbackHttp: true,
    fetchImpl: async () => jsonResponse(localCard)
  }), /Loopback/);
  await assert.rejects(A2AHttpJsonClient.discover("https://localhost/.well-known/agent-card.json", {
    allowLoopbackHttp: true,
    fetchImpl: async () => jsonResponse(localCard)
  }), /Loopback/);
  const client = await A2AHttpJsonClient.discover("http://127.0.0.1:4321/.well-known/agent-card.json", {
    allowLoopbackHttp: true,
    fetchImpl: async () => jsonResponse(localCard)
  });
  assert.ok(client instanceof A2AHttpJsonClient);
});

test("bounds Agent Card discovery timeout and response size", async () => {
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    timeoutMs: 99,
    fetchImpl: async () => jsonResponse(card)
  }), /timeoutMs/);
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    maxCardBytes: 512,
    fetchImpl: async () => jsonResponse(card)
  }), /maxCardBytes/);
  const largeCard = { ...card, description: "x".repeat(2048) };
  await assert.rejects(A2AHttpJsonClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    maxCardBytes: 1024,
    fetchImpl: async () => jsonResponse(largeCard)
  }), /size limit/);
});
