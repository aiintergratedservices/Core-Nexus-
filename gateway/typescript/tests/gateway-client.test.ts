/**
 * Mock-server tests for GatewayClient, mirroring gateway/python/tests/test_client.py.
 * No live network: a loopback HTTP server answers with canned responses.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { GatewayClient, GatewayError } from "../src/index.ts";

interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
}

const seen: Seen[] = [];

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
  const body = req.method === "POST" ? await readBody(req) : undefined;
  seen.push({ method: req.method ?? "", path: url.pathname, auth: req.headers.authorization, body });

  if (req.method === "GET" && url.pathname === "/.well-known/personal-agent-gateway") {
    return sendJson(res, 200, {
      contractVersion: "1.0",
      gatewayId: "gateway-123",
      displayName: "Test Agent",
      capabilities: ["agent.invoke", "provider.invoke"],
      agentCapabilities: ["general-assistant", "research"],
      supportedProviders: ["local-echo"],
      authMethods: ["owner-approved-pairing"],
      privacy: { providerCredentialsRemainAtGateway: true, privateMemorySharedByDefault: false },
    });
  }
  if (req.method === "GET" && url.pathname === "/v1/owner/overview") {
    return sendJson(res, 200, { connections: [], grants: [], audit: [] });
  }
  if (req.method === "GET" && url.pathname === "/redirect") {
    res.writeHead(302, { Location: "http://127.0.0.1:1/steal" });
    return res.end();
  }
  if (req.method === "GET" && url.pathname === "/oversize") {
    const raw = JSON.stringify({ data: "x".repeat(3000) });
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) });
    return res.end(raw);
  }
  if (req.method === "GET" && url.pathname === "/not-json") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("not json at all");
  }
  if (req.method === "POST" && url.pathname === "/v1/pairing/exchange") {
    return sendJson(res, 201, { accessToken: "paired-secret", connectionId: "connection-123" });
  }
  if (req.method === "POST" && url.pathname === "/v1/grants") {
    return sendJson(res, 201, { grantId: "grant-123", ...(body as Record<string, unknown>) });
  }
  if (req.method === "POST" && url.pathname === "/v1/invocations") {
    return sendJson(res, 200, {
      invocationId: "invocation-123",
      gatewayId: "gateway-123",
      capability: "general-assistant",
      provider: null,
      model: null,
      status: "completed",
      output: "Hello from the test agent",
      completedAt: "2026-12-12T00:00:00.000Z",
    });
  }
  if (req.method === "POST" && url.pathname.endsWith("/revoke")) {
    return sendJson(res, 200, { revoked: true });
  }
  return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
});

let baseUrl = "";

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

test("public discovery sends no credential", async () => {
  const result = await new GatewayClient(baseUrl).discover();
  assert.equal(result.displayName, "Test Agent");
  assert.deepEqual(result.agentCapabilities, ["general-assistant", "research"]);
  assert.equal(seen.at(-1)?.auth, undefined);
});

test("pair stores access token in memory", async () => {
  const client = new GatewayClient(baseUrl);
  const result = await client.pair("approved-code");
  assert.equal(client.accessToken, "paired-secret");
  assert.equal(client.connectionId, "connection-123");
  assert.equal(result.connectionId, "connection-123");
});

test("grant requires owner token and uses it", async () => {
  const client = new GatewayClient(baseUrl, { ownerToken: "owner-secret" });
  const result = await client.createGrant({
    connectionId: "connection-123",
    projectId: "project-123",
    purpose: "Review selected brief",
    allowedCapabilities: ["general-assistant"],
    expiresAt: "2027-01-01T00:00:00Z",
  });
  assert.equal(result.grantId, "grant-123");
  assert.equal(seen.at(-1)?.auth, "Bearer owner-secret");
});

test("invoke uses paired token and request id", async () => {
  const client = new GatewayClient(baseUrl, { accessToken: "paired-secret" });
  const result = await client.invoke({
    grantId: "grant-123",
    projectId: "project-123",
    purpose: "Review selected brief",
    capability: "general-assistant",
    inputText: "Selected context only",
  });
  assert.equal(result.output, "Hello from the test agent");
  const last = seen.at(-1);
  assert.equal(last?.method, "POST");
  assert.equal(last?.path, "/v1/invocations");
  assert.equal(last?.auth, "Bearer paired-secret");
  const payload = last?.body as Record<string, unknown>;
  assert.equal(typeof payload.requestId, "string");
  assert.ok((payload.requestId as string).length > 0);
  assert.ok((payload.sentAt as string).endsWith("Z"));
});

test("invoke requires a capability or provider plus model", async () => {
  const client = new GatewayClient(baseUrl, { accessToken: "paired-secret" });
  await assert.rejects(
    () =>
      client.invoke({
        grantId: "grant-123",
        projectId: "project-123",
        purpose: "x",
        inputText: "Selected context only",
      }),
    /specify a capability or both provider and model/,
  );
});

test("remote http is rejected", () => {
  assert.throws(() => new GatewayClient("http://agent.example.com"), /remote URLs must use HTTPS/);
});

test("base url with credentials, query, or fragment is rejected", () => {
  assert.throws(() => new GatewayClient("https://user:pass@example.com/"), /must not contain credentials/);
  assert.throws(() => new GatewayClient("https://example.com/?x=1"), /must not contain credentials/);
});

test("owner overview requires owner token", async () => {
  await assert.rejects(() => new GatewayClient(baseUrl).ownerOverview(), /ownerToken is required/);
});

test("revoke grant and connection use the owner token", async () => {
  const client = new GatewayClient(baseUrl, { ownerToken: "owner-secret" });
  await client.revokeGrant("grant-123");
  assert.equal(seen.at(-1)?.path, "/v1/grants/grant-123/revoke");
  assert.equal(seen.at(-1)?.auth, "Bearer owner-secret");
  await client.revokeConnection("connection-123");
  assert.equal(seen.at(-1)?.path, "/v1/connections/connection-123/revoke");
});

test("http error is structured", async () => {
  const { requestJson, validateBaseUrl } = await import("../src/http.ts");
  await assert.rejects(
    requestJson({
      baseUrl: validateBaseUrl(baseUrl),
      method: "GET",
      path: "missing",
      timeoutMs: 5000,
      maxResponseBytes: 1_048_576,
      userAgent: "test",
    }),
    (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, "NOT_FOUND");
      assert.equal(error.status, 404);
      return true;
    },
  );
});

test("redirect is not followed", async () => {
  const { requestJson, validateBaseUrl } = await import("../src/http.ts");
  await assert.rejects(
    requestJson({
      baseUrl: validateBaseUrl(baseUrl),
      method: "GET",
      path: "redirect",
      token: "secret",
      timeoutMs: 5000,
      maxResponseBytes: 1_048_576,
      userAgent: "test",
    }),
    (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.status, 302);
      return true;
    },
  );
});

test("oversize response is rejected", async () => {
  const { requestJson, validateBaseUrl } = await import("../src/http.ts");
  await assert.rejects(
    requestJson({
      baseUrl: validateBaseUrl(baseUrl),
      method: "GET",
      path: "oversize",
      timeoutMs: 5000,
      maxResponseBytes: 1024,
      userAgent: "test",
    }),
    (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, "RESPONSE_TOO_LARGE");
      return true;
    },
  );
});

test("non-json response is rejected", async () => {
  const { requestJson, validateBaseUrl } = await import("../src/http.ts");
  await assert.rejects(
    requestJson({
      baseUrl: validateBaseUrl(baseUrl),
      method: "GET",
      path: "not-json",
      timeoutMs: 5000,
      maxResponseBytes: 1_048_576,
      userAgent: "test",
    }),
    (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, "INVALID_RESPONSE");
      return true;
    },
  );
});

test("capability negotiation returns the supported intersection", async () => {
  const client = new GatewayClient(baseUrl);
  const full = await client.negotiateCapabilities(["general-assistant"]);
  assert.deepEqual(full, { supported: ["general-assistant"], missing: [], limitedMode: false });

  const partial = await client.negotiateCapabilities(["general-assistant", "coding"]);
  assert.deepEqual(partial.supported, ["general-assistant"]);
  assert.deepEqual(partial.missing, ["coding"]);
  assert.equal(partial.limitedMode, true);

  const none = await client.negotiateCapabilities(["coding"]);
  assert.deepEqual(none.supported, []);
  assert.deepEqual(none.missing, ["coding"]);
  assert.equal(none.limitedMode, false);
});

test("timeout and size options are validated", () => {
  assert.throws(() => new GatewayClient(baseUrl, { timeoutSeconds: 0 }), /timeoutSeconds/);
  assert.throws(() => new GatewayClient(baseUrl, { timeoutSeconds: 301 }), /timeoutSeconds/);
  assert.throws(() => new GatewayClient(baseUrl, { maxResponseBytes: 100 }), /maxResponseBytes/);
});
