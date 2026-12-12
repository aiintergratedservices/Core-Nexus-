import test from "node:test";
import assert from "node:assert/strict";
import { connectA2AAgent } from "./connect.mjs";

const card = {
  name: "Protocol Plural Agent",
  description: "Supports multiple A2A bindings",
  version: "1.0.0",
  supportedInterfaces: [
    { url: "https://agent.example.test/rpc", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
    { url: "https://agent.example.test/a2a/v1", protocolBinding: "HTTP+JSON", protocolVersion: "1.0" }
  ],
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: []
};

const response = (value) => new Response(JSON.stringify(value), {
  headers: { "content-type": "application/a2a+json" }
});

test("negotiates the first supported A2A binding in Agent Card preference order", async () => {
  const client = await connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => response(card)
  });
  assert.equal(client.protocolBinding, "JSONRPC");
});

test("skips unsupported bindings and selects a supported same-origin interface", async () => {
  const mixed = {
    ...card,
    supportedInterfaces: [
      { url: "https://agent.example.test/grpc", protocolBinding: "GRPC", protocolVersion: "1.0" },
      card.supportedInterfaces[1]
    ]
  };
  const client = await connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => response(mixed)
  });
  assert.equal(client.protocolBinding, "HTTP+JSON");
});

test("requires explicit cross-origin approval when no same-origin binding is available", async () => {
  const cross = {
    ...card,
    supportedInterfaces: [{ ...card.supportedInterfaces[0], url: "https://other.example.test/rpc" }]
  };
  await assert.rejects(connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => response(cross)
  }), /cross-origin approval/);
  const approved = await connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    allowCrossOriginInterface: true,
    fetchImpl: async () => response(cross)
  });
  assert.equal(approved.protocolBinding, "JSONRPC");
});

test("fails closed for signed cards without a verifier and unsupported interface sets", async () => {
  await assert.rejects(connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => response({ ...card, signatures: [{ signature: "x" }] })
  }), /signature verifier/);
  await assert.rejects(connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    fetchImpl: async () => response({
      ...card,
      supportedInterfaces: [{ url: "https://agent.example.test/grpc", protocolBinding: "GRPC", protocolVersion: "1.0" }]
    })
  }), /no supported A2A 1.0/);
});

test("uses the owner's authorization value during discovery and connector setup", async () => {
  let init;
  const client = await connectA2AAgent("https://agent.example.test/.well-known/agent-card.json", {
    authorization: "Bearer owner-approved-token",
    fetchImpl: async (_url, requestInit) => {
      init = requestInit;
      return response(card);
    }
  });
  assert.equal(init.headers.authorization, "Bearer owner-approved-token");
  assert.equal(client.protocolBinding, "JSONRPC");
});
