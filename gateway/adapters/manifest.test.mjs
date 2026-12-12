import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("./", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));

test("adapter manifest schema is valid JSON Schema 2020-12", async () => {
  const schema = await readJson("adapter-manifest.schema.json");
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  for (const key of schema.required) assert.ok(schema.properties[key], `missing schema property: ${key}`);
});

for (const example of [
  "examples/minimal-webhook.adapter.json",
  "examples/a2a-http-json.adapter.json",
  "examples/a2a-jsonrpc.adapter.json",
  "examples/mcp-streamable-http.adapter.json",
  "examples/manual-relay.adapter.json",
]) {
  test(`${example} declares safe, bounded compatibility`, async () => {
    const manifest = await readJson(example);
    assert.equal(manifest.manifestVersion, "1.0");
    assert.ok(manifest.adapterId);
    assert.ok(manifest.contractVersions.length > 0);
    assert.ok(manifest.capabilities.length > 0);
    assert.equal(manifest.security.ownerApprovalRequired, true);
    assert.equal(manifest.security.remoteTlsRequired, true);
    assert.equal(manifest.security.selectedContextOnly, true);
    assert.equal(manifest.security.providerCredentialsStayWithOwner, true);
    assert.ok(Object.values(manifest.features).every((value) => typeof value === "boolean"));
    assert.ok(manifest.limits.maxInputBytes > 0);
    assert.ok(manifest.limits.maxOutputBytes > 0);
    if (manifest.integration.runtime === "remote-service" || manifest.integration.runtime === "managed-connector") {
      assert.equal(new URL(manifest.integration.endpoint).protocol, "https:");
    }
    if (manifest.integration.runtime === "manual") {
      assert.equal(manifest.integration.transport, "manual");
      assert.equal(manifest.integration.role, "relay");
      assert.equal(manifest.features.streaming, false);
      assert.equal(manifest.features.cancellation, false);
    }
  });
}

test("conformance fixture set includes critical fail-closed cases", async () => {
  const suite = await readJson("conformance/cases.json");
  const ids = new Set(suite.cases.map((item) => item.id));
  for (const required of [
    "grant.project-purpose-binding",
    "grant.expiry-revocation",
    "request.replay",
    "transport.ssrf-private-address",
    "privacy.private-memory-default",
    "manual-relay.explicit-human-step",
    "limited-mode.unsupported-media-hidden",
  ]) assert.ok(ids.has(required), `missing conformance case: ${required}`);
});
