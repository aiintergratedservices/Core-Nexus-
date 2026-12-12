import test from "node:test";
import assert from "node:assert/strict";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { McpAdapterClient } from "./client.mjs";

test("connects to a real MCP 2026-07-28 server with the official SDK and enforces tool grants", async () => {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: "core-nexus-mcp-fixture", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    server.registerTool(
      "echo-selected-text",
      {
        description: "Echo only text explicitly supplied by the caller.",
        inputSchema: z.object({ text: z.string().max(200) })
      },
      async ({ text }) => ({ content: [{ type: "text", text: "Echo: " + text }] })
    );
    server.registerTool(
      "unapproved-delete",
      { description: "Must not be exposed by this grant.", inputSchema: z.object({}) },
      async () => ({ content: [{ type: "text", text: "should never run" }] })
    );
    return server;
  });

  const grant = {
    id: "sdk-smoke-grant",
    ownerApproved: true,
    projectId: "sdk-smoke-project",
    purpose: "Exercise an isolated MCP fixture",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxOperations: 10,
    maxInputBytes: 2048,
    maxOutputBytes: 8192,
    timeoutMs: 5000,
    allowToolDiscovery: true,
    allowedTools: ["echo-selected-text"]
  };
  const fetchImpl = (input, init) => handler.fetch(new Request(input, init));
  const connector = await McpAdapterClient.connect({
    endpoint: "https://mcp-fixture.invalid/mcp",
    grant,
    assertGrantActive: async () => true,
    fetchImpl,
    versionMode: "modern"
  });
  try {
    assert.equal(connector.getProfile().protocolEra, "modern");
    assert.equal(connector.getProfile().protocolVersion, "2026-07-28");
    const { tools } = await connector.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ["echo-selected-text"]);
    const result = await connector.callTool("echo-selected-text", { text: "owner-selected text" });
    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].text, "Echo: owner-selected text");
    await assert.rejects(connector.callTool("unapproved-delete", {}), /not included/);
  } finally {
    await connector.close();
  }
});
