/**
 * Runnable example for the Core Nexus TypeScript/JavaScript SDK.
 *
 * Starts the reference gateway runtime on loopback (no live server, no
 * credentials, no network) and runs the full GatewayClient flow against it:
 * discover -> negotiate -> pair -> grant -> invoke -> overview -> revoke.
 *
 * Run after building the SDK:
 *   npm --prefix gateway/typescript run build
 *   node gateway/typescript/examples/basic-usage.mjs
 */
import { GatewayClient, GatewayError } from "../dist/index.js";
import { createGatewayServer } from "../../src/server.mjs";

const OWNER_TOKEN = "owner-token-for-example-only-0123456789";
const PAIRING_CODE = "pairing-code-for-example";

const gateway = createGatewayServer({
  displayName: "Example Personal Agent",
  supportedProviders: ["local-echo"],
  supportedModels: ["agent-v1"],
  agentCapabilities: ["general-assistant", "research"],
  agent: {
    invoke: async (request) => `Example agent handled ${request.input}`,
  },
  ownerToken: OWNER_TOKEN,
  pairingCode: PAIRING_CODE,
  requireHttps: false,
});

await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
const address = gateway.server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

try {
  const client = new GatewayClient(baseUrl, { ownerToken: OWNER_TOKEN });

  const discovery = await client.discover();
  console.log("Compatible agent:", discovery.displayName);
  console.log("Capabilities:", discovery.agentCapabilities);

  const negotiated = await client.negotiateCapabilities(["general-assistant", "coding"]);
  console.log("Negotiated:", negotiated);

  const paired = await client.pair(PAIRING_CODE);
  console.log("Paired connection:", paired.connectionId);

  const grant = await client.createGrant({
    connectionId: paired.connectionId,
    projectId: "project-123",
    purpose: "Summarize the selected project brief",
    allowedCapabilities: ["general-assistant"],
    allowedProviders: ["local-echo"],
    allowedModels: ["agent-v1"],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxInputChars: 4000,
    maxOutputChars: 12000,
    maxInvocations: 10,
  });
  console.log("Grant:", grant.grantId);

  const result = await client.invoke({
    grantId: grant.grantId,
    projectId: "project-123",
    purpose: "Summarize the selected project brief",
    capability: "general-assistant",
    provider: "local-echo",
    model: "agent-v1",
    inputText: "Only context the owner explicitly selected belongs here.",
  });
  console.log("Invocation output:", result.output);

  const overview = await client.ownerOverview();
  console.log("Owner overview:", overview.connections.length, "connection(s),", overview.grants.length, "grant(s)");

  await client.revokeGrant(grant.grantId);
  await client.revokeConnection(paired.connectionId);
  console.log("Grant and connection revoked.");
} catch (error) {
  if (error instanceof GatewayError) {
    console.error(`Gateway request failed: ${error.code} (${error.status})`);
  } else {
    throw error;
  }
} finally {
  await gateway.close();
}
