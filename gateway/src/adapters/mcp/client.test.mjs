import test from "node:test";
import assert from "node:assert/strict";
import { McpAdapterClient, MCP_SPEC_BASELINE, MCP_SDK_REQUIRED_VERSION } from "./client.mjs";

function makeGrant(overrides = {}) {
  return {
    id: "grant-1",
    ownerApproved: true,
    projectId: "project-1",
    purpose: "Summarize owner-selected project files",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxOperations: 20,
    maxInputBytes: 1024,
    maxOutputBytes: 4096,
    timeoutMs: 5000,
    allowToolDiscovery: true,
    allowedTools: ["search"],
    allowResourceDiscovery: true,
    allowedResources: ["project://summary"],
    allowPromptDiscovery: true,
    allowedPrompts: ["summarize"],
    ...overrides
  };
}

function fakeSdk({ era = "modern", toolResult, resourceResult, promptResult } = {}) {
  const state = { clientOptions: null, transportOptions: null, url: null, calls: [], closed: false };
  class FakeTransport {
    constructor(url, options) {
      state.url = url.toString();
      state.transportOptions = options;
      this.protocolVersion = era === "modern" ? MCP_SPEC_BASELINE : "2025-11-25";
    }
    async close() { state.closed = true; }
  }
  class FakeClient {
    constructor(info, options) { state.clientOptions = { info, options }; }
    async connect(transport) { this.transport = transport; }
    getProtocolEra() { return era; }
    getServerVersion() { return { name: "test-mcp", version: "1.0.0" }; }
    getServerCapabilities() { return { tools: {}, resources: {}, prompts: {} }; }
    getInstructions() { return "Only use the explicitly granted tools."; }
    async listTools() {
      state.calls.push(["listTools"]);
      return { tools: [{ name: "search" }, { name: "delete-all" }] };
    }
    async callTool(request, options) {
      state.calls.push(["callTool", request, options]);
      return toolResult ?? { content: [{ type: "text", text: "safe result" }] };
    }
    async listResources() {
      state.calls.push(["listResources"]);
      return { resources: [{ uri: "project://summary" }, { uri: "secrets://all" }] };
    }
    async readResource(request) {
      state.calls.push(["readResource", request]);
      return resourceResult ?? { contents: [{ uri: request.uri, text: "owner-approved resource" }] };
    }
    async listPrompts() {
      state.calls.push(["listPrompts"]);
      return { prompts: [{ name: "summarize" }, { name: "exfiltrate" }] };
    }
    async getPrompt(request) {
      state.calls.push(["getPrompt", request]);
      return promptResult ?? { messages: [{ role: "user", content: { type: "text", text: "summarize selected context" } }] };
    }
    async close() { state.closed = true; }
  }
  return { sdk: { Client: FakeClient, StreamableHTTPClientTransport: FakeTransport }, state };
}

test("connects with the official SDK v2 shape and automatic modern/legacy negotiation", async () => {
  const { sdk, state } = fakeSdk();
  const activeCalls = [];
  const connector = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async (scope) => { activeCalls.push(scope); return true; },
    tokenProvider: async () => "short-lived-token",
    fetchImpl: async () => new Response("{}"),
    sdk
  });
  assert.equal(state.url, "https://tools.example.test/mcp");
  assert.equal(state.clientOptions.options.versionNegotiation.mode, "auto");
  assert.equal(state.transportOptions.redirectPolicy, "same-origin");
  assert.equal(state.transportOptions.requestInit.redirect, "error");
  assert.equal(await state.transportOptions.authProvider.token(), "short-lived-token");
  assert.equal(connector.getProfile().protocolEra, "modern");
  assert.equal(connector.getProfile().specBaseline, "2026-07-28");
  assert.equal(activeCalls[0].operation, "connection.open");
  await connector.close();
  assert.equal(state.closed, true);
});

test("lists only owner-granted tools, resources, and prompts", async () => {
  const { sdk, state } = fakeSdk();
  const connector = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async () => true,
    sdk
  });
  assert.deepEqual((await connector.listTools()).tools.map((tool) => tool.name), ["search"]);
  assert.deepEqual((await connector.listResources()).resources.map((resource) => resource.uri), ["project://summary"]);
  assert.deepEqual((await connector.listPrompts()).prompts.map((prompt) => prompt.name), ["summarize"]);
  await connector.readResource("project://summary");
  await connector.getPrompt("summarize", { style: "brief" });
  assert.ok(state.calls.some((call) => call[0] === "readResource"));
  assert.ok(state.calls.some((call) => call[0] === "getPrompt"));
  await connector.close();
});

test("requires exact tool/resource/prompt grants and bounds tool arguments", async () => {
  const { sdk } = fakeSdk();
  const connector = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async () => true,
    sdk
  });
  await assert.rejects(connector.callTool("delete-all", {}), /not included/);
  await assert.rejects(connector.readResource("secrets://all"), /not included/);
  await assert.rejects(connector.getPrompt("exfiltrate"), /not included/);
  await assert.rejects(connector.callTool("search", { text: "x".repeat(2000) }), /input limit/);
  await connector.close();
});

test("checks revocation before each scoped operation and enforces the operation budget", async () => {
  const { sdk } = fakeSdk();
  let active = true;
  const connector = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant({ maxOperations: 2 }),
    assertGrantActive: async () => active,
    sdk
  });
  await connector.listTools();
  active = false;
  await assert.rejects(connector.callTool("search", {}), /revoked/);
  active = true;
  await assert.rejects(connector.listTools(), /budget is exhausted/);
  await connector.close();
});

test("enforces output bounds and fails closed when discovery is not approved", async () => {
  const large = fakeSdk({ toolResult: { content: [{ type: "text", text: "x".repeat(6000) }] } });
  const connector = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async () => true,
    sdk: large.sdk
  });
  await assert.rejects(connector.callTool("search", {}), /output limit/);
  await connector.close();

  const noDiscovery = await McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant({ allowToolDiscovery: false }),
    assertGrantActive: async () => true,
    sdk: fakeSdk().sdk
  });
  await assert.rejects(noDiscovery.listTools(), /not owner-approved/);
  await noDiscovery.close();
});

test("rejects insecure/private endpoints and permits loopback HTTP only by explicit opt-in", async () => {
  const sdk = fakeSdk().sdk;
  const base = { grant: makeGrant(), assertGrantActive: async () => true, sdk };
  await assert.rejects(McpAdapterClient.connect({ ...base, endpoint: "http://tools.example.test/mcp" }), /HTTPS/);
  await assert.rejects(McpAdapterClient.connect({ ...base, endpoint: "https://127.0.0.1/mcp" }), /Loopback/);
  await assert.rejects(McpAdapterClient.connect({ ...base, endpoint: "https://tools.example.test/mcp?token=secret" }), /query parameters/);
  await assert.rejects(McpAdapterClient.connect({ ...base, endpoint: "http://127.0.0.1:4321/mcp" }), /Loopback/);
  const local = await McpAdapterClient.connect({
    ...base,
    endpoint: "http://127.0.0.1:4321/mcp",
    allowLoopbackHttp: true
  });
  await local.close();
});

test("requires a live owner-approved grant before opening a connection", async () => {
  const { sdk, state } = fakeSdk();
  await assert.rejects(McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant({ ownerApproved: false }),
    assertGrantActive: async () => true,
    sdk
  }), /owner-approved/);
  await assert.rejects(McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async () => false,
    sdk
  }), /no longer authorized/);
  assert.equal(state.url, null);
});

test("pins modern protocol when explicitly requested and rejects legacy downgrade", async () => {
  const { sdk, state } = fakeSdk({ era: "legacy" });
  await assert.rejects(McpAdapterClient.connect({
    endpoint: "https://tools.example.test/mcp",
    grant: makeGrant(),
    assertGrantActive: async () => true,
    versionMode: "modern",
    sdk
  }), /pinned 2026-07-28/);
  assert.deepEqual(state.clientOptions.options.versionNegotiation.mode, { pin: "2026-07-28" });
  assert.equal(state.closed, true);
});

test("exports the current SDK and protocol baselines", () => {
  assert.equal(MCP_SPEC_BASELINE, "2026-07-28");
  assert.equal(MCP_SDK_REQUIRED_VERSION, "2.5.0");
});
