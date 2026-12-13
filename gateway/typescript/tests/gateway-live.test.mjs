/**
 * Live interop test: the TypeScript GatewayClient against the real Node.js
 * reference gateway runtime (`gateway/src/server.mjs`) over loopback HTTP.
 * No external network. This proves the SDK speaks the actual contract,
 * not just the mock shape in gateway-client.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { GatewayClient, GatewayError } from "../src/index.ts";
import { createGatewayServer } from "../../src/server.mjs";

const OWNER_TOKEN = "owner-token-for-tests-only-0123456789";
const PAIRING_CODE = "pairing-code-for-tests";

async function listen(t, gateway) {
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => gateway.close());
  const address = gateway.server.address();
  if (typeof address !== "object" || !address) throw new Error("gateway did not listen");
  return `http://127.0.0.1:${address.port}`;
}

test("SDK completes discover, pair, grant, invoke, revoke against the real runtime", async (t) => {
  const calls = [];
  const gateway = createGatewayServer({
    displayName: "Test Personal Agent",
    supportedProviders: ["local-echo"],
    supportedModels: ["agent-v1"],
    agentCapabilities: ["general-assistant", "research"],
    agent: {
      invoke: async (request) => {
        calls.push(request);
        return `handled by ${request.provider}/${request.model}: ${request.input}`;
      },
    },
    ownerToken: OWNER_TOKEN,
    pairingCode: PAIRING_CODE,
    requireHttps: false,
  });
  const baseUrl = await listen(t, gateway);

  const client = new GatewayClient(baseUrl, { ownerToken: OWNER_TOKEN });

  const discovery = await client.discover();
  assert.equal(discovery.contractVersion, "1.0");
  assert.equal(discovery.displayName, "Test Personal Agent");
  assert.deepEqual(discovery.agentCapabilities, ["general-assistant", "research"]);

  const negotiation = await client.negotiateCapabilities(["general-assistant", "coding"]);
  assert.deepEqual(negotiation.supported, ["general-assistant"]);
  assert.deepEqual(negotiation.missing, ["coding"]);
  assert.equal(negotiation.limitedMode, true);

  const paired = await client.pair(PAIRING_CODE);
  assert.equal(typeof paired.accessToken, "string");
  assert.equal(client.connectionId, paired.connectionId);

  const grant = await client.createGrant({
    connectionId: paired.connectionId,
    projectId: "project-123",
    purpose: "Review the selected design brief",
    allowedCapabilities: ["general-assistant"],
    allowedProviders: ["local-echo"],
    allowedModels: ["agent-v1"],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxInputChars: 2000,
    maxOutputChars: 4000,
    maxInvocations: 10,
  });
  assert.equal(typeof grant.grantId, "string");

  const result = await client.invoke({
    grantId: grant.grantId,
    projectId: "project-123",
    purpose: "Review the selected design brief",
    capability: "general-assistant",
    provider: "local-echo",
    model: "agent-v1",
    inputText: "Only the selected context.",
  });
  assert.equal(result.status, "completed");
  assert.match(result.output, /handled by local-echo\/agent-v1/);
  assert.equal(result.gatewayId, discovery.gatewayId);

  const overview = await client.ownerOverview();
  assert.equal(overview.connections.length, 1);
  assert.equal(overview.grants.length, 1);

  await client.revokeGrant(grant.grantId);
  await assert.rejects(
    client.invoke({
      grantId: grant.grantId,
      projectId: "project-123",
      purpose: "Review the selected design brief",
      capability: "general-assistant",
      inputText: "Again.",
    }),
    (error) => {
      assert.ok(error instanceof GatewayError);
      assert.ok([401, 403].includes(error.status));
      return true;
    },
  );

  await client.revokeConnection(paired.connectionId);
  assert.equal(calls.length, 1);
});

test("SDK surfaces the runtime replay protection on a reused request id", async (t) => {
  const gateway = createGatewayServer({
    displayName: "Test Personal Agent",
    supportedProviders: ["local-echo"],
    agentCapabilities: ["general-assistant"],
    agent: { invoke: async () => "ok" },
    ownerToken: OWNER_TOKEN,
    pairingCode: PAIRING_CODE,
    requireHttps: false,
  });
  const baseUrl = await listen(t, gateway);

  const client = new GatewayClient(baseUrl, { ownerToken: OWNER_TOKEN });
  const paired = await client.pair(PAIRING_CODE);
  const grant = await client.createGrant({
    connectionId: paired.connectionId,
    projectId: "project-123",
    purpose: "Replay check",
    allowedCapabilities: ["general-assistant"],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const requestId = "00000000-0000-4000-8000-000000000001";
  const invokeArgs = {
    grantId: grant.grantId,
    projectId: "project-123",
    purpose: "Replay check",
    capability: "general-assistant",
    inputText: "Once only.",
    requestId,
  };
  const first = await client.invoke(invokeArgs);
  assert.equal(first.status, "completed");
  await assert.rejects(
    client.invoke(invokeArgs),
    (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.status, 409);
      return true;
    },
  );
});
