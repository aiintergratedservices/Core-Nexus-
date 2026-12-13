// Offline interop tests: Core Nexus A2A clients against the local reference
// peer. No network access. The peer mirrors real-peer behaviour observed
// Dec 2026 (SuperOptiX / AI SENSE), including the application/json-only
// rule on HTTP+JSON message:send that caught the client's former
// `application/a2a+json` request content type.
import test from "node:test";
import assert from "node:assert/strict";
import { A2AHttpJsonClient } from "./http-json-client.mjs";
import { A2AJsonRpcClient } from "./json-rpc-client.mjs";
import { createReferencePeer } from "./reference-peer.mjs";

const loopback = { allowLoopbackHttp: true };

test("HTTP+JSON client interoperates with the local reference peer", async () => {
  const peer = await createReferencePeer().start();
  try {
    const client = await A2AHttpJsonClient.discover(peer.cardUrl, { ...loopback, timeoutMs: 5000 });
    assert.equal(client.agentCard.name, "Core Nexus A2A Reference Peer");
    assert.equal(client.interface.protocolBinding, "HTTP+JSON");

    const sent = await client.sendMessage("Only the owner's selected task text.");
    assert.equal(sent.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(sent.task.status.message.parts[0].text, "Reference peer received: Only the owner's selected task text.");

    const fetched = await client.getTask(sent.task.id);
    assert.equal(fetched.id, sent.task.id);
    assert.equal(fetched.status.state, "TASK_STATE_COMPLETED");

    const held = await client.sendMessage("hold");
    assert.equal(held.task.status.state, "TASK_STATE_WORKING");
    const cancelled = await client.cancelTask(held.task.id);
    assert.equal(cancelled.status.state, "TASK_STATE_CANCELED");
  } finally {
    await peer.close();
  }
});

test("HTTP+JSON reference peer rejects the non-standard a2a+json content type", async () => {
  const peer = await createReferencePeer().start();
  try {
    const response = await fetch(`${peer.baseUrl}/message:send`, {
      method: "POST",
      headers: { "content-type": "application/a2a+json", "A2A-Version": "1.0" },
      body: JSON.stringify({ message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "hi" }] } })
    });
    assert.equal(response.status, 415);
  } finally {
    await peer.close();
  }
});

test("JSON-RPC client interoperates with the local reference peer", async () => {
  const peer = await createReferencePeer().start();
  try {
    const client = await A2AJsonRpcClient.discover(peer.cardUrl, { ...loopback, timeoutMs: 5000 });
    assert.equal(client.interface.protocolBinding, "JSONRPC");

    const sent = await client.sendMessage("Only the owner's selected task text.");
    assert.equal(sent.task.status.state, "TASK_STATE_COMPLETED");
    assert.equal(sent.task.status.message.parts[0].text, "Reference peer received: Only the owner's selected task text.");

    const fetched = await client.getTask(sent.task.id);
    assert.equal(fetched.id, sent.task.id);

    const listed = await client.listTasks({ pageSize: 10 });
    assert.ok(listed.tasks.some((task) => task.id === sent.task.id));
    assert.equal(listed.totalSize, listed.tasks.length);

    const held = await client.sendMessage("hold");
    const cancelled = await client.cancelTask(held.task.id);
    assert.equal(cancelled.status.state, "TASK_STATE_CANCELED");
  } finally {
    await peer.close();
  }
});

test("JSON-RPC client surfaces a peer task-not-found error with its code", async () => {
  const peer = await createReferencePeer().start();
  try {
    const client = await A2AJsonRpcClient.discover(peer.cardUrl, { ...loopback, timeoutMs: 5000 });
    await assert.rejects(client.getTask("no-such-task"), (error) => {
      assert.equal(error.code, "A2A_JSONRPC_ERROR");
      assert.equal(error.rpcCode, -32001);
      return true;
    });
  } finally {
    await peer.close();
  }
});

test("reference peer answers both JSON-RPC method-name sets", async () => {
  const peer = await createReferencePeer().start();
  try {
    for (const method of ["SendMessage", "message/send"]) {
      const response = await fetch(`${peer.baseUrl}/a2a/jsonrpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `probe-${method}`,
          method,
          params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "hi" }] } }
        })
      });
      const payload = await response.json();
      assert.equal(payload.result.task.status.state, "TASK_STATE_COMPLETED");
    }
    const unknown = await fetch(`${peer.baseUrl}/a2a/jsonrpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "probe-unknown", method: "NoSuchMethod", params: {} })
    });
    const unknownPayload = await unknown.json();
    assert.equal(unknownPayload.error.code, -32601);
  } finally {
    await peer.close();
  }
});
