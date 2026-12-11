import { createGatewayServer } from "./server.mjs";

const adapterPath = process.env.NEXUS_AGENT_ADAPTER;
if (!adapterPath) throw new Error("Set NEXUS_AGENT_ADAPTER to a trusted local adapter module.");
const adapterUrl = new URL(adapterPath, `file://${process.cwd()}/`);
const adapter = await import(adapterUrl.href);
if (typeof adapter.invoke !== "function") throw new Error("Adapter module must export async function invoke(context).");

const gateway = createGatewayServer({
  gatewayId: process.env.NEXUS_GATEWAY_ID,
  displayName: process.env.NEXUS_GATEWAY_NAME ?? "Personal Agent",
  supportedProviders: (process.env.NEXUS_SUPPORTED_PROVIDERS ?? "").split(",").map((v) => v.trim()).filter(Boolean),
  supportedModels: (process.env.NEXUS_SUPPORTED_MODELS ?? "").split(",").map((v) => v.trim()).filter(Boolean),
  agentCapabilities: (process.env.NEXUS_AGENT_CAPABILITIES ?? "general-assistant").split(",").map((v) => v.trim()).filter(Boolean),
  agent: { invoke: adapter.invoke },
  ownerToken: process.env.NEXUS_OWNER_TOKEN,
  pairingCode: process.env.NEXUS_PAIRING_CODE,
  requireHttps: process.env.NEXUS_REQUIRE_HTTPS !== "false",
  trustedProxy: process.env.NEXUS_TRUST_PROXY === "true",
  stateFile: process.env.NEXUS_STATE_FILE || null,
  stateKey: process.env.NEXUS_STATE_KEY || null
});
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);
gateway.server.listen(port, host, () => {
  process.stdout.write(`Personal Agent Gateway listening on ${host}:${port}\\n`);
});
const shutdown = () => gateway.close().finally(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
