import test from "node:test";
import assert from "node:assert/strict";
import {
  A2AJsonRpcClient,
  A2A_JSONRPC_VERSION,
  getA2AJsonRpcAgentCardUrl
} from "./json-rpc-client.mjs";

const card = {
  name: "Example JSON-RPC Agent",
  description: "A test agent",
  version: "1.0.0",
  supportedInterfaces: [
    { url: "https://agent.example.test/a2a/v1", protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
    { url: "https://agent.example.test/rpc", protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "tenant-rpc" }
  ],
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [{ id: "research", name: "Research", description: "Research selected context", tags: ["research"] }]
};

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "content-type": "application/json" }
});
const rpcResponse = (id, result) => ({ jsonrpc: "2.0", id, result });

test("builds the standard A2A Agent Card URL", () => {
  assert.equal(getA2AJsonRpcAgentCardUrl("https://agent.example.test"), "https://agent.example.test/.well-known/agent-card.json");
  assert.throws(() => getA2AJsonRpcAgentCardUrl("http://agent.example.test"), /HTTPS/);
});

test("discovers JSON-RPC binding and sends a standards-shaped SendMessage request", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (init.method === "GET") return jsonResponse(card);
    const request = JSON.parse(init.body);
    return jsonResponse(rpcResponse(request.id, {
      task: { id: "task-1", status: { state: "TASK_STATE_WORKING" } }
    }));
  };
  const client = await A2AJsonRpcClient.discover("https://agent.example.test/.well-known/agent-card.json", { fetchImpl, authorization: "Bearer owner-approved-token" });
  const result = await client.sendMessage("Only selected task context.");
  assert.equal(result.task.id, "task-1");
  assert.equal(calls[1].url, "https://agent.example.test/rpc");
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.redirect, "error");
  assert.equal(calls[0].init.headers.authorization, "Bearer owner-approved-token");
  assert.equal(calls[1].init.headers.authorization, "Bearer owner-approved-token");
  assert.equal(calls[1].init.headers["A2A-Version"], A2A_JSONRPC_VERSION);
  assert.equal(calls[1].init.headers["content-type"], "application/json");
  const request = JSON.parse(calls[1].init.body);
  assert.equal(request.jsonrpc, "2.0");
  assert.equal(request.method, "SendMessage");
  assert.equal(request.params.tenant, "tenant-rpc");
  assert.equal(request.params.message.role, "ROLE_USER");
  assert.equal(request.params.message.parts[0].text, "Only selected task context.");
  assert.deepEqual(request.params.configuration.acceptedOutputModes, ["text/plain"]);
  assert.equal(request.params.configuration.returnImmediately, true);
});

test("uses JSON-RPC GetTask, CancelTask, and ListTasks methods", async () => {
  const calls = [];
  const client = new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: card.supportedInterfaces[1],
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      calls.push(request);
      if (request.method === "ListTasks") return jsonResponse(rpcResponse(request.id, { tasks: [{ id: "task-1" }], nextPageToken: "next", pageSize: 5, totalSize: 1 }));
      return jsonResponse(rpcResponse(request.id, { id: "task-1", status: { state: "TASK_STATE_COMPLETED" } }));
    }
  });
  assert.equal((await client.getTask("task-1", { historyLength: 2 })).id, "task-1");
  assert.equal((await client.cancelTask("task-1")).id, "task-1");
  assert.equal((await client.listTasks({ contextId: "ctx-1", pageSize: 5, historyLength: 2, statusTimestampAfter: "2026-01-01T00:00:00Z", includeArtifacts: false })).tasks[0].id, "task-1");
  assert.deepEqual(calls.map((call) => call.method), ["GetTask", "CancelTask", "ListTasks"]);
  assert.equal(calls[0].params.id, "task-1");
  assert.equal(calls[0].params.historyLength, 2);
  assert.equal(calls[1].params.tenant, "tenant-rpc");
  assert.equal(calls[2].params.contextId, "ctx-1");
  assert.equal(calls[2].params.historyLength, 2);
  assert.equal(calls[2].params.statusTimestampAfter, "2026-01-01T00:00:00Z");
  assert.equal(calls[2].params.includeArtifacts, false);
});

test("requires exact JSON-RPC envelope correlation and sanitizes peer errors", async () => {
  const mismatch = new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: card.supportedInterfaces[1],
    fetchImpl: async () => jsonResponse({ jsonrpc: "2.0", id: "wrong", result: { task: { id: "x" } } })
  });
  await assert.rejects(mismatch.sendMessage("hello"), /response envelope is invalid/);

  const arrayResult = new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: card.supportedInterfaces[1],
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      return jsonResponse(rpcResponse(request.id, []));
    }
  });
  await assert.rejects(arrayResult.sendMessage("hello"), /no result object/);

  const peerError = new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: card.supportedInterfaces[1],
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      return jsonResponse({ jsonrpc: "2.0", id: request.id, error: { code: -32001, message: "secret internal detail" } });
    }
  });
  await assert.rejects(peerError.sendMessage("hello"), (error) => {
    assert.equal(error.code, "A2A_JSONRPC_ERROR");
    assert.equal(error.rpcCode, -32001);
    assert.doesNotMatch(error.message, /secret internal detail/);
    return true;
  });
});

test("rejects insecure endpoints, cross-origin interfaces, and unverified signed cards", async () => {
  assert.throws(() => new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: { ...card.supportedInterfaces[1], url: "http://agent.example.test/rpc" }
  }), /HTTPS/);
  assert.throws(() => new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: { ...card.supportedInterfaces[1], url: "https://127.0.0.1/rpc" }
  }), /Loopback/);
  const cross = { ...card, supportedInterfaces: [{ ...card.supportedInterfaces[1], url: "https://other.example.test/rpc" }] };
  await assert.rejects(A2AJsonRpcClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse(cross)
  }), /origin differs/);
  await assert.rejects(A2AJsonRpcClient.discover("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse({ ...card, signatures: [{ signature: "x" }] })
  }), /signature verifier/);
});

test("requires owner-configured auth when the Agent Card declares security", () => {
  assert.throws(() => new A2AJsonRpcClient({
    agentCard: { ...card, security: [{ bearerAuth: [] }] },
    selectedInterface: card.supportedInterfaces[1]
  }), /authentication requirements/);
});

test("bounds requests, responses, task identifiers, and list pagination", async () => {
  const oversized = new A2AJsonRpcClient({
    agentCard: card,
    selectedInterface: card.supportedInterfaces[1],
    maxResponseBytes: 1024,
    fetchImpl: async () => jsonResponse({ jsonrpc: "2.0", id: "x", result: { padding: "x".repeat(2048) } })
  });
  await assert.rejects(oversized.sendMessage("x".repeat(65 * 1024)), /64 KiB/);
  await assert.rejects(oversized.sendMessage("hello"), /size limit/);
  await assert.rejects(oversized.getTask(" "), /taskId/);
  await assert.rejects(oversized.listTasks({ pageSize: 101 }), /pageSize/);
  await assert.rejects(oversized.listTasks({ historyLength: 101 }), /historyLength/);
  const noText = new A2AJsonRpcClient({
    agentCard: { ...card, defaultInputModes: ["application/json"] },
    selectedInterface: card.supportedInterfaces[1],
    fetchImpl: async () => jsonResponse({})
  });
  await assert.rejects(noText.sendMessage("hello"), /text\\/plain/);
});

test("permits HTTP loopback only with explicit development opt-in", async () => {
  const localCard = {
    ...card,
    supportedInterfaces: [{ ...card.supportedInterfaces[1], url: "http://127.0.0.1:4321/rpc" }]
  };
  await assert.rejects(A2AJsonRpcClient.discover("http://127.0.0.1:4321/.well-known/agent-card.json", {
    fetchImpl: async () => jsonResponse(localCard)
  }), /Loopback/);
  await assert.rejects(A2AJsonRpcClient.discover("https://127.0.0.1/.well-known/agent-card.json", {
    allowLoopbackHttp: true,
    fetchImpl: async () => jsonResponse(localCard)
  }), /Loopback/);
  const client = await A2AJsonRpcClient.discover("http://127.0.0.1:4321/.well-known/agent-card.json", {
    allowLoopbackHttp: true,
    fetchImpl: async () => jsonResponse(localCard)
  });
  assert.ok(client instanceof A2AJsonRpcClient);
});
