import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { validateAdapterManifest, negotiateAdapterCapabilities } from "./manifest.mjs";

const root = new URL("../../adapters/", import.meta.url);
const schema = JSON.parse(await readFile(new URL("adapter-manifest.schema.json", root), "utf8"));
const webhook = JSON.parse(await readFile(new URL("examples/minimal-webhook.adapter.json", root), "utf8"));
const manual = JSON.parse(await readFile(new URL("examples/manual-relay.adapter.json", root), "utf8"));
const a2a = JSON.parse(await readFile(new URL("examples/a2a-http-json.adapter.json", root), "utf8"));
const a2aJsonRpc = JSON.parse(await readFile(new URL("examples/a2a-jsonrpc.adapter.json", root), "utf8"));
const mcp = JSON.parse(await readFile(new URL("examples/mcp-streamable-http.adapter.json", root), "utf8"));

test("accepts the documented webhook and manual relay manifests", () => {
  assert.deepEqual(validateAdapterManifest(webhook, schema), { valid: true, errors: [] });
  assert.deepEqual(validateAdapterManifest(manual, schema), { valid: true, errors: [] });
  assert.deepEqual(validateAdapterManifest(a2a, schema), { valid: true, errors: [] });
  assert.deepEqual(validateAdapterManifest(a2aJsonRpc, schema), { valid: true, errors: [] });
  assert.deepEqual(validateAdapterManifest(mcp, schema), { valid: true, errors: [] });
});

test("rejects unknown fields instead of silently accepting unreviewed metadata", () => {
  const invalid = structuredClone(webhook);
  invalid.integration.unreviewedExecutionMode = "shell";
  const result = validateAdapterManifest(invalid, schema);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("unknown property")));
});

test("rejects remote plaintext, local/private address literals, and embedded credentials", () => {
  for (const endpoint of [
    "http://agent.example.com/hooks",
    "https://127.0.0.1/hooks",
    "https://10.0.0.5/hooks",
    "https://user:password@agent.example.com/hooks"
  ]) {
    const result = validateAdapterManifest({
      ...webhook,
      integration: { ...webhook.integration, endpoint }
    }, schema);
    assert.equal(result.valid, false, endpoint);
  }
});

test("rejects missing owner approval and permissions not declared as capabilities", () => {
  const noApproval = structuredClone(webhook);
  noApproval.security.ownerApprovalRequired = false;
  assert.equal(validateAdapterManifest(noApproval, schema).valid, false);
  const undeclared = structuredClone(webhook);
  undeclared.permissionsRequested = ["agent.execute.shell"];
  const result = validateAdapterManifest(undeclared, schema);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("not declared in capabilities")));
});

test("capability negotiation is the intersection of declaration, test, platform, grant, and policy", () => {
  const result = negotiateAdapterCapabilities({
    manifest: webhook,
    testedCapabilities: ["agent.invoke.text"],
    supportedCapabilities: ["agent.invoke.text", "agent.execute.shell"],
    grantedCapabilities: ["agent.invoke.text"],
    policyCapabilities: ["agent.invoke.text"],
    testedFeatures: ["text", "structuredJson"],
    supportedFeatures: ["text", "structuredJson"],
    grantedFeatures: ["text"],
    policyFeatures: ["text", "structuredJson"]
  });
  assert.deepEqual(result.enabledCapabilities, ["agent.invoke.text"]);
  assert.equal(result.enabledFeatures.text, true);
  assert.equal(result.enabledFeatures.structuredJson, false);
  assert.equal(result.disabledFeatures.structuredJson, "not-owner-granted");
  assert.equal(result.mode, "limited");
  assert.equal(result.enabledFeatures.audio, false);
});

test("missing trusted capability grants fail closed", () => {
  const result = negotiateAdapterCapabilities({ manifest: webhook });
  assert.deepEqual(result.enabledCapabilities, []);
  assert.equal(result.mode, "limited");
  assert.equal(result.disabledCapabilities[0].reason, "not-conformance-tested");
});

test("manual relay never advertises autonomous transport features", () => {
  const result = validateAdapterManifest(manual, schema);
  assert.equal(result.valid, true);
  assert.equal(manual.integration.transport, "manual");
  assert.equal(manual.features.streaming, false);
  assert.equal(manual.features.cancellation, false);
});

test("validation CLI returns machine-readable success for a valid manifest", () => {
  const cli = fileURLToPath(new URL("./validate-cli.mjs", import.meta.url));
  const fixture = fileURLToPath(new URL("../../adapters/examples/minimal-webhook.adapter.json", import.meta.url));
  const result = spawnSync(process.execPath, [cli, fixture], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.valid, true);
  assert.equal(output.adapterId, "community.example.webhook");
  assert.match(output.notice, /not .* certification/i);
});

test("managed remote connectors are subject to the same endpoint safety checks", () => {
  const insecure = {
    ...a2a,
    integration: { ...a2a.integration, endpoint: "http://agent.example.test/a2a" }
  };
  const result = validateAdapterManifest(insecure, schema);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("HTTPS")));
});

test("MCP adapter manifest requests explicit owner-scoped capabilities", () => {
  assert.equal(mcp.integration.protocol, "mcp");
  assert.equal(mcp.integration.protocolVersion, "2026-07-28");
  assert.ok(mcp.capabilities.includes("mcp.tools.call"));
  assert.ok(mcp.capabilities.includes("mcp.resources.read"));
  assert.ok(mcp.capabilities.includes("mcp.prompts.get"));
  assert.equal(mcp.features.cancellation, false);
  assert.equal(mcp.features.longRunningTasks, false);
});

test("A2A JSON-RPC manifest is versioned and does not advertise unimplemented streaming", () => {
  assert.equal(a2aJsonRpc.integration.protocol, "a2a");
  assert.equal(a2aJsonRpc.integration.protocolVersion, "1.0");
  assert.ok(a2aJsonRpc.capabilities.includes("agent.tasks.cancel"));
  assert.equal(a2aJsonRpc.features.streaming, false);
  assert.equal(a2aJsonRpc.features.progressEvents, false);
});
