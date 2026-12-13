// Offline interop test: the real McpAdapterClient (official SDK v2) against a
// hand-rolled legacy-era MCP server speaking 2025-06-18 over Streamable
// HTTP. No network access.
//
// This covers the negotiation path the live probes exercised in Dec 2026:
// GitMCP (2025-03-26) and freeapi.watch (2025-06-18) only speak legacy
// protocol versions, yet the adapter connected and listed tools in `auto`
// mode and correctly refused them in pinned `modern` mode. The modern path
// is already covered by sdk-smoke.mjs with the real SDK server; the fake-SDK
// suite covers grant policy. This file proves the legacy path with the real
// client code.
//
// The official SDK is an optional peer dependency, so this test skips
// cleanly when it is not installed (plain `npm test`). It runs for real in
// the `mcp-sdk-integration` CI job, where the pinned SDK is installed.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { McpAdapterClient } from "./client.mjs";

const LEGACY_VERSION = "2025-06-18";

async function loadSdk(t) {
  try {
    return await import("@modelcontextprotocol/client");
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND") {
      t.skip("optional @modelcontextprotocol/client SDK is not installed");
      return null;
    }
    throw error;
  }
}

function makeGrant(toolNames) {
  return {
    id: "legacy-peer-grant",
    ownerApproved: true,
    projectId: "legacy-peer-project",
    purpose: "Exercise a legacy-era MCP reference peer",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxOperations: 10,
    maxInputBytes: 2048,
    maxOutputBytes: 8192,
    timeoutMs: 5000,
    allowToolDiscovery: true,
    allowedTools: toolNames
  };
}

// Minimal legacy MCP server: plain JSON-RPC over POST, no SSE stream,
// no session id (stateless), protocol version pinned to 2025-06-18.
function startLegacyPeer() {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/mcp") {
        res.writeHead(405, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "method not allowed" }));
        return;
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { res.writeHead(400); res.end(); return; }
      // JSON-RPC notification (no id): acknowledge, no body.
      if (body.id === undefined) { res.writeHead(202); res.end(); return; }
      const reply = (result) => {
        const payload = JSON.stringify({ jsonrpc: "2.0", id: body.id, result });
        res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
        res.end(payload);
      };
      const replyError = (code, message) => {
        const payload = JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code, message } });
        res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
        res.end(payload);
      };
      if (body.method === "initialize") {
        reply({
          protocolVersion: LEGACY_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "core-nexus-mcp-reference-peer", version: "1.0.0" }
        });
        return;
      }
      if (body.method === "tools/list") {
        reply({
          tools: [{
            name: "echo-selected-text",
            description: "Echo only text explicitly supplied by the caller.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"]
            }
          }]
        });
        return;
      }
      if (body.method === "tools/call") {
        const text = body.params?.arguments?.text;
        if (body.params?.name !== "echo-selected-text" || typeof text !== "string") {
          replyError(-32602, "unknown tool or invalid arguments");
          return;
        }
        reply({ content: [{ type: "text", text: `Echo: ${text}` }] });
        return;
      }
      if (body.method === "ping") { reply({}); return; }
      replyError(-32601, `Method not found: ${body.method}`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      endpoint: `http://127.0.0.1:${server.address().port}/mcp`,
      close: () => new Promise((done) => server.close(done))
    }));
  });
}

test("legacy 2025-06-18 peer: auto mode connects, lists, and calls a granted tool", async (t) => {
  const sdk = await loadSdk(t);
  if (!sdk) return;
  const peer = await startLegacyPeer();
  const connector = await McpAdapterClient.connect({
    endpoint: peer.endpoint,
    grant: makeGrant(["echo-selected-text"]),
    assertGrantActive: async () => true,
    allowLoopbackHttp: true,
    versionMode: "auto",
    sdk
  });
  try {
    const profile = connector.getProfile();
    assert.equal(profile.protocolVersion, LEGACY_VERSION);
    const { tools } = await connector.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ["echo-selected-text"]);
    const result = await connector.callTool("echo-selected-text", { text: "owner-selected text" });
    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, "Echo: owner-selected text");
  } finally {
    await connector.close();
    await peer.close();
  }
});

test("legacy 2025-06-18 peer: pinned modern mode refuses the old server", async (t) => {
  const sdk = await loadSdk(t);
  if (!sdk) return;
  const peer = await startLegacyPeer();
  try {
    await assert.rejects(
      McpAdapterClient.connect({
        endpoint: peer.endpoint,
        grant: makeGrant(["echo-selected-text"]),
        assertGrantActive: async () => true,
        allowLoopbackHttp: true,
        versionMode: "modern",
        sdk
      }),
      /did not negotiate|pinned|2026-07-28/
    );
  } finally {
    await peer.close();
  }
});
