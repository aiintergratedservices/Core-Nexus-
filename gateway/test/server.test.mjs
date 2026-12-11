import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createGatewayServer } from "../src/server.mjs";

const testWithTimeout = (name, fn) => test(name, { timeout: 15_000 }, fn);

const OWNER = "owner-token-for-tests-only-0123456789";
const PAIR = "pairing-code-for-tests";
const baseGrant = (connectionId) => ({
  connectionId,
  projectId: "project-123",
  purpose: "Review the selected design brief",
  allowedProviders: ["kortana-local", "custom-provider"],
  allowedModels: ["agent-v1", "local-model"],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  maxInputChars: 2000,
  maxOutputChars: 4000,
  maxInvocations: 10
});

async function fixture(t, options = {}) {
  const calls = [];
  const gateway = createGatewayServer({
    displayName: "Test Personal Agent",
    supportedProviders: ["*"],
    agentCapabilities: ["general-assistant", "research"],
    agent: options.agent ?? { invoke: async (request) => { calls.push(request); return `handled by ${request.provider}/${request.model}: ${request.input}`; } },
    ownerToken: OWNER,
    pairingCode: PAIR,
    requireHttps: false,
    ...(options.invocationTimeoutMs ? { invocationTimeoutMs: options.invocationTimeoutMs } : {}),
    ...(options.maxConcurrentInvocations ? { maxConcurrentInvocations: options.maxConcurrentInvocations } : {})
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  const address = gateway.server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => gateway.close());
  const request = async (path, { method = "GET", token, body } = {}) => fetch(origin + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const pairResponse = await request("/v1/pairing/exchange", { method: "POST", body: { pairingCode: PAIR } });
  assert.equal(pairResponse.status, 201);
  const paired = await pairResponse.json();
  const grantResponse = await request("/v1/grants", { method: "POST", token: OWNER, body: baseGrant(paired.connectionId) });
  assert.equal(grantResponse.status, 201);
  const grant = await grantResponse.json();
  return { request, paired, grant, calls, gateway };
}

testWithTimeout("discovery is public and exposes no credential material", async (t) => {
  const { request } = await fixture(t);
  const response = await request("/.well-known/personal-agent-gateway");
  assert.equal(response.status, 200);
  const doc = await response.json();
  assert.equal(doc.contractVersion, "1.0");
  assert.deepEqual(doc.capabilities, ["agent.invoke", "provider.invoke"]);
  assert.deepEqual(doc.agentCapabilities, ["general-assistant", "research"]);
  assert.equal(JSON.stringify(doc).includes(OWNER), false);
  assert.equal(JSON.stringify(doc).includes(PAIR), false);
});

testWithTimeout("owner overview is authenticated and exposes lifecycle metadata without credentials or prompt content", async (t) => {
  const { request, paired, grant } = await fixture(t);
  const denied = await request("/v1/owner/overview");
  assert.equal(denied.status, 401);
  const response = await request("/v1/owner/overview", { token: OWNER });
  assert.equal(response.status, 200);
  const overview = await response.json();
  assert.equal(overview.connections.length, 1);
  assert.equal(overview.connections[0].connectionId, paired.connectionId);
  assert.equal(overview.connections[0].active, true);
  assert.equal(overview.grants.length, 1);
  assert.equal(overview.grants[0].grantId, grant.grantId);
  assert.equal(overview.grants[0].projectId, "project-123");
  assert.equal(overview.grants[0].active, true);
  const serialized = JSON.stringify(overview);
  assert.equal(serialized.includes(paired.accessToken), false);
  assert.equal(serialized.includes(OWNER), false);
  assert.equal(serialized.includes(PAIR), false);
  assert.equal(serialized.includes("raw prompt"), false);
});

testWithTimeout("provider invocation is not advertised or grantable unless the gateway declares provider support", async (t) => {
  const gateway = createGatewayServer({
    displayName: "Agent-only Gateway",
    agentCapabilities: ["general-assistant"],
    agent: { invoke: async () => "agent-only response" },
    ownerToken: OWNER,
    pairingCode: PAIR,
    requireHttps: false
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => gateway.close());
  const origin = `http://127.0.0.1:${gateway.server.address().port}`;
  const request = (path, { method = "GET", token, body } = {}) => fetch(origin + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const discovery = await request("/.well-known/personal-agent-gateway");
  assert.deepEqual((await discovery.json()).capabilities, ["agent.invoke"]);
  const pairedResponse = await request("/v1/pairing/exchange", { method: "POST", body: { pairingCode: PAIR } });
  const paired = await pairedResponse.json();
  const grant = await request("/v1/grants", {
    method: "POST",
    token: OWNER,
    body: {
      connectionId: paired.connectionId,
      projectId: "project-123",
      purpose: "Use only the native agent capability",
      allowedProviders: ["unadvertised-provider"],
      allowedModels: ["any-model"],
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    }
  });
  assert.equal(grant.status, 400);
  assert.equal((await grant.json()).error.code, "INVALID_GRANT");
});

testWithTimeout("any provider-neutral agent adapter can receive an explicitly granted invocation", async (t) => {
  const { request, paired, grant, calls } = await fixture(t);
  const requestId = randomUUID();
  const response = await request("/v1/invocations", {
    method: "POST",
    token: paired.accessToken,
    body: {
      requestId, sentAt: new Date().toISOString(), grantId: grant.grantId, projectId: "project-123",
      purpose: "Review the selected design brief", provider: "kortana-local",
      model: "agent-v1", input: "Review this one selected brief."
    }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, "completed");
  assert.match(result.output, /kortana-local\/agent-v1/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "Review this one selected brief.");
});

testWithTimeout("rejects replayed request identifiers", async (t) => {
  const { request, paired, grant } = await fixture(t);
  const body = {
    requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId, projectId: "project-123",
    purpose: "Review the selected design brief", provider: "custom-provider",
    model: "local-model", input: "One request."
  };
  const first = await request("/v1/invocations", { method: "POST", token: paired.accessToken, body });
  const second = await request("/v1/invocations", { method: "POST", token: paired.accessToken, body });
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
});

testWithTimeout("denies cross-project use and provider/model expansion", async (t) => {
  const { request, paired, grant } = await fixture(t);
  const base = {
    requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId, projectId: "another-project",
    purpose: "Review the selected design brief", provider: "custom-provider",
    model: "local-model", input: "Do not leak this."
  };
  const crossProject = await request("/v1/invocations", { method: "POST", token: paired.accessToken, body: base });
  assert.equal(crossProject.status, 403);
  const wrongProvider = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: { ...base, requestId: randomUUID(), projectId: "project-123", provider: "unapproved-provider" }
  });
  assert.equal(wrongProvider.status, 403);
});

testWithTimeout("owner revocation blocks the next invocation", async (t) => {
  const { request, paired, grant } = await fixture(t);
  const revoked = await request(`/v1/grants/${grant.grantId}/revoke`, { method: "POST", token: OWNER });
  assert.equal(revoked.status, 200);
  const invocation = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId, projectId: "project-123",
      purpose: "Review the selected design brief", provider: "kortana-local",
      model: "agent-v1", input: "This must be denied."
    }
  });
  assert.equal(invocation.status, 403);
});

testWithTimeout("rejects re-pairing and unauthenticated invocation", async (t) => {
  const { request } = await fixture(t);
  const pairing = await request("/v1/pairing/exchange", { method: "POST", body: { pairingCode: "wrong-code" } });
  assert.equal(pairing.status, 409);
  const invocation = await request("/v1/invocations", { method: "POST", body: {} });
  assert.equal(invocation.status, 401);
});

testWithTimeout("pairing codes are one-time", async (t) => {
  const { request } = await fixture(t);
  const second = await request("/v1/pairing/exchange", { method: "POST", body: { pairingCode: PAIR } });
  assert.equal(second.status, 409);
});

testWithTimeout("rejects stale invocation timestamps", async (t) => {
  const { request, paired, grant } = await fixture(t);
  const response = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      grantId: grant.grantId, projectId: "project-123",
      purpose: "Review the selected design brief", provider: "kortana-local",
      model: "agent-v1", input: "Stale request."
    }
  });
  assert.equal(response.status, 400);
});

testWithTimeout("invocation deadlines return a bounded timeout response", async (t) => {
  const { request, paired, grant } = await fixture(t, {
    invocationTimeoutMs: 1_000,
    agent: { invoke: () => new Promise(() => {}) }
  });
  const response = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId,
      projectId: "project-123", purpose: "Review the selected design brief",
      provider: "kortana-local", model: "agent-v1", input: "This agent never responds."
    }
  });
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error.code, "INVOCATION_TIMEOUT");
});

testWithTimeout("gateway enforces a bounded number of concurrent invocations", async (t) => {
  let finishAgent;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const { request, paired, grant } = await fixture(t, {
    maxConcurrentInvocations: 1,
    agent: { invoke: () => new Promise((resolve) => { finishAgent = resolve; markStarted(); }) }
  });
  const payload = (requestId) => ({
    requestId, sentAt: new Date().toISOString(), grantId: grant.grantId,
    projectId: "project-123", purpose: "Review the selected design brief",
    provider: "kortana-local", model: "agent-v1", input: "One bounded invocation."
  });
  const first = request("/v1/invocations", { method: "POST", token: paired.accessToken, body: payload(randomUUID()) });
  await started;
  const second = await request("/v1/invocations", { method: "POST", token: paired.accessToken, body: payload(randomUUID()) });
  assert.equal(second.status, 429);
  assert.equal((await second.json()).error.code, "CONCURRENCY_LIMIT");
  finishAgent("First invocation completed.");
  assert.equal((await first).status, 200);
});

testWithTimeout("revocation suppresses the result of an invocation already in progress", async (t) => {
  let finishAgent;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const gateway = createGatewayServer({
    displayName: "Revocation Test Agent",
    supportedProviders: ["*"],
    agent: { invoke: () => new Promise((resolve) => { finishAgent = resolve; markStarted(); }) },
    ownerToken: OWNER,
    pairingCode: PAIR,
    requireHttps: false
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${gateway.server.address().port}`;
  t.after(async () => gateway.close());
  const call = async (path, { token, body } = {}) => fetch(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });
  const pairedResponse = await call("/v1/pairing/exchange", { body: { pairingCode: PAIR } });
  const paired = await pairedResponse.json();
  const grantResponse = await call("/v1/grants", { token: OWNER, body: baseGrant(paired.connectionId) });
  assert.equal(grantResponse.status, 201, "revocation test must create its provider-scoped grant");
  const grant = await grantResponse.json();
  const pending = call("/v1/invocations", {
    token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId,
      projectId: "project-123", purpose: "Review the selected design brief",
      provider: "kortana-local", model: "agent-v1", input: "Sensitive selected context."
    }
  });
  await started;
  const revoked = await call(`/v1/grants/${grant.grantId}/revoke`, { token: OWNER, body: {} });
  assert.equal(revoked.status, 200);
  finishAgent("This answer must never be returned.");
  const response = await pending;
  assert.equal(response.status, 403);
  assert.equal(JSON.stringify(await response.json()).includes("This answer must never be returned."), false);
});

testWithTimeout("rejects an invalid pairing code before a connection exists", async (t) => {
  const gateway = createGatewayServer({
    displayName: "Pairing Test Agent",
    agent: { invoke: async () => "unused" },
    ownerToken: OWNER,
    pairingCode: PAIR,
    requireHttps: false
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => gateway.close());
  const response = await fetch(`http://127.0.0.1:${gateway.server.address().port}/v1/pairing/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pairingCode: "incorrect-pairing-code" })
  });
  assert.equal(response.status, 401);
});

testWithTimeout("owner can revoke a paired connection", async (t) => {
  const { request, paired } = await fixture(t);
  const response = await request(`/v1/connections/${paired.connectionId}/revoke`, { method: "POST", token: OWNER });
  assert.equal(response.status, 200);
  const attempt = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: "00000000-0000-4000-8000-000000000000",
      projectId: "project-123", purpose: "Review the selected design brief",
      provider: "kortana-local", model: "agent-v1", input: "This must not run."
    }
  });
  assert.equal(attempt.status, 401);
});

testWithTimeout("a personal agent can be invoked by capability without a provider brand or model", async (t) => {
  const { request, paired, calls } = await fixture(t);
  const grantResponse = await request("/v1/grants", {
    method: "POST", token: OWNER,
    body: {
      connectionId: paired.connectionId,
      projectId: "project-123",
      purpose: "Research the selected topic",
      allowedCapabilities: ["research"],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      maxInvocations: 5
    }
  });
  assert.equal(grantResponse.status, 201);
  const grant = await grantResponse.json();
  const response = await request("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(),
      grantId: grant.grantId, projectId: "project-123",
      purpose: "Research the selected topic", capability: "research",
      input: "Research this one selected topic."
    }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.capability, "research");
  assert.equal(result.provider, null);
  assert.equal(result.model, null);
  assert.equal(calls[0].capability, "research");
  assert.equal(calls[0].provider, null);
});

testWithTimeout("encrypted persistence survives restart without storing bearer or owner secrets in plaintext", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nexus-gateway-state-"));
  const stateFile = join(directory, "gateway-state.enc");
  const stateKey = "a".repeat(64);
  let gateway = createGatewayServer({
    displayName: "Persistent Test Agent",
    agent: { invoke: async ({ input }) => `persisted agent: ${input}` },
    supportedProviders: ["*"],
    ownerToken: OWNER,
    pairingCode: PAIR,
    stateFile,
    stateKey,
    requireHttps: false
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  const firstOrigin = `http://127.0.0.1:${gateway.server.address().port}`;
  const firstRequest = (path, { method = "GET", token, body } = {}) => fetch(firstOrigin + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const pairedResponse = await firstRequest("/v1/pairing/exchange", { method: "POST", body: { pairingCode: PAIR } });
  const paired = await pairedResponse.json();
  const grantResponse = await firstRequest("/v1/grants", { method: "POST", token: OWNER, body: baseGrant(paired.connectionId) });
  const grant = await grantResponse.json();
  const originalDiscovery = await firstRequest("/.well-known/personal-agent-gateway");
  const originalGatewayId = (await originalDiscovery.json()).gatewayId;
  await gateway.close();

  const encryptedFile = readFileSync(stateFile, "utf8");
  assert.equal(encryptedFile.includes(OWNER), false);
  assert.equal(encryptedFile.includes(PAIR), false);
  assert.equal(encryptedFile.includes(paired.accessToken), false);
  assert.equal((statSync(stateFile).mode & 0o777), 0o600);

  gateway = createGatewayServer({
    displayName: "Persistent Test Agent",
    agent: { invoke: async ({ input }) => `persisted agent: ${input}` },
    supportedProviders: ["*"],
    ownerToken: OWNER,
    pairingCode: PAIR,
    stateFile,
    stateKey,
    requireHttps: false
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await gateway.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const secondOrigin = `http://127.0.0.1:${gateway.server.address().port}`;
  const secondRequest = (path, { method = "GET", token, body } = {}) => fetch(secondOrigin + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const discovery = await secondRequest("/.well-known/personal-agent-gateway");
  assert.equal((await discovery.json()).gatewayId, originalGatewayId);
  const reusedPairing = await secondRequest("/v1/pairing/exchange", { method: "POST", body: { pairingCode: PAIR } });
  assert.equal(reusedPairing.status, 409);
  const invocation = await secondRequest("/v1/invocations", {
    method: "POST", token: paired.accessToken,
    body: {
      requestId: randomUUID(), sentAt: new Date().toISOString(), grantId: grant.grantId,
      projectId: "project-123", purpose: "Review the selected design brief",
      provider: "custom-provider", model: "local-model", input: "selected task context"
    }
  });
  assert.equal(invocation.status, 200);
  assert.equal((await invocation.json()).output, "persisted agent: selected task context");
});

testWithTimeout("generic HTTP adapter maps an agent-native task without vendor assumptions", async (t) => {
  const previousEndpoint = process.env.NEXUS_AGENT_HTTP_ENDPOINT;
  const previousToken = process.env.NEXUS_AGENT_HTTP_TOKEN;
  t.after(() => {
    if (previousEndpoint === undefined) delete process.env.NEXUS_AGENT_HTTP_ENDPOINT;
    else process.env.NEXUS_AGENT_HTTP_ENDPOINT = previousEndpoint;
    if (previousToken === undefined) delete process.env.NEXUS_AGENT_HTTP_TOKEN;
    else process.env.NEXUS_AGENT_HTTP_TOKEN = previousToken;
  });
  process.env.NEXUS_AGENT_HTTP_ENDPOINT = "http://127.0.0.1:9000/task";
  process.env.NEXUS_AGENT_HTTP_TOKEN = "local-agent-token";
  const bridge = await import("../examples/http-agent-adapter.mjs?test=" + randomUUID());
  let sentBody;
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "http://127.0.0.1:9000/task");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer local-agent-token");
    sentBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ output: "Independent agent response" }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  });
  const output = await bridge.invoke({
    invocationId: "invocation-123", capability: "research", provider: null, model: null,
    input: "Only this project task", purpose: "Research this project", projectId: "project-123",
    signal: new AbortController().signal
  });
  assert.equal(output, "Independent agent response");
  assert.equal(sentBody.capability, "research");
  assert.equal(sentBody.prompt, "Only this project task");
  assert.equal(sentBody.projectId, "project-123");
  assert.equal(fetchMock.mock.callCount(), 1);
});

testWithTimeout("generic HTTP adapter rejects insecure remote endpoints and URL credentials", async (t) => {
  const previousEndpoint = process.env.NEXUS_AGENT_HTTP_ENDPOINT;
  t.after(() => {
    if (previousEndpoint === undefined) delete process.env.NEXUS_AGENT_HTTP_ENDPOINT;
    else process.env.NEXUS_AGENT_HTTP_ENDPOINT = previousEndpoint;
  });
  process.env.NEXUS_AGENT_HTTP_ENDPOINT = "http://agent.example.com/task";
  await assert.rejects(import("../examples/http-agent-adapter.mjs?test=" + randomUUID()), /must use HTTPS/);
  process.env.NEXUS_AGENT_HTTP_ENDPOINT = "https://user:password@agent.example.com/task";
  await assert.rejects(import("../examples/http-agent-adapter.mjs?test=" + randomUUID()), /must not contain credentials/);
});
