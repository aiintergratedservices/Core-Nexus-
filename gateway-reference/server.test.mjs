import test from "node:test";
import assert from "node:assert/strict";
import { createGatewayServer } from "./server.mjs";

async function fixture(overrides = {}) {
  let revoked = false; let invoked = 0; let audited = [];
  const server = createGatewayServer({
    gatewayId: "agent-gateway-1", displayName: "Test assistant", ownerSubject: "owner-1",
    providers: ["openai"], models: { openai: ["gpt-test"] },
    resolveAccessToken: async token => token === "valid-token" ? { subject: "nexus-install-1", owner_subject: "owner-1", audience: "agent-gateway-1", expires_at: Date.now() + 60_000 } : null,
    loadGrant: async id => id === "grant-1" ? { id, subject: "nexus-install-1", owner_subject: "owner-1", audience: "agent-gateway-1", project_id: "project-1", purposes: ["room.reply"], providers: ["openai"], models: ["gpt-test"], max_input_chars: 1000, max_output_tokens: 256, expires_at: Date.now() + 60_000 } : null,
    isRevoked: async () => revoked,
    providerInvoker: async args => { invoked++; assert.equal(args.provider, "openai"); return { output: "safe test response" }; },
    audit: async event => audited.push(event),
    ...overrides
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}`, setRevoked: value => { revoked = value; }, getInvoked: () => invoked, audited };
}
const payload = () => ({ request_id: "request-12345678", provider: "openai", model: "gpt-test", input: "hello", purpose: "room.reply", project_id: "project-1", delegation_grant: "grant-1", nonce: "nonce-value-123456", timestamp: Date.now() });
const post = (url, body, token = "valid-token") => fetch(url + "/v1/invocations", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

test("publishes capability discovery without credentials", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  const response = await fetch(f.url + "/.well-known/personal-agent-gateway");
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.capabilities, ["provider.invoke"]);
  assert.equal(JSON.stringify(body).includes("api_key"), false);
});
test("invokes only with an active scoped grant", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  const response = await post(f.url, payload());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).output, "safe test response");
  assert.equal(f.getInvoked(), 1);
});
test("rejects missing authentication", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  assert.equal((await post(f.url, payload(), "bad-token")).status, 401);
  assert.equal(f.getInvoked(), 0);
});
test("rejects provider outside grant", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  const body = payload(); body.provider = "anthropic";
  assert.equal((await post(f.url, body)).status, 403);
  assert.equal(f.getInvoked(), 0);
});
test("rejects revoked grants", async t => {
  const f = await fixture(); t.after(() => f.server.close()); f.setRevoked(true);
  assert.equal((await post(f.url, payload())).status, 403);
  assert.equal(f.getInvoked(), 0);
});
test("rejects replayed nonce", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  const body = payload();
  assert.equal((await post(f.url, body)).status, 200);
  body.request_id = "request-87654321";
  assert.equal((await post(f.url, body)).status, 409);
  assert.equal(f.getInvoked(), 1);
});

test("rejects a grant from a different project", async t => {
  const f = await fixture(); t.after(() => f.server.close());
  const body = payload(); body.project_id = "project-2";
  assert.equal((await post(f.url, body)).status, 403);
  assert.equal(f.getInvoked(), 0);
});
test("rejects an expired delegation grant", async t => {
  const f = await fixture({ loadGrant: async () => ({ id: "expired", subject: "nexus-install-1", owner_subject: "owner-1", audience: "agent-gateway-1", project_id: "project-1", purposes: ["room.reply"], providers: ["openai"], models: ["gpt-test"], max_input_chars: 1000, expires_at: Date.now() - 1 }) });
  t.after(() => f.server.close());
  assert.equal((await post(f.url, payload())).status, 403);
  assert.equal(f.getInvoked(), 0);
});
test("does not leak provider exception details", async t => {
  const f = await fixture({ providerInvoker: async () => { throw new Error("SECRET_API_KEY=do-not-leak"); } });
  t.after(() => f.server.close());
  const response = await post(f.url, payload());
  assert.equal(response.status, 500);
  assert.equal(JSON.stringify(await response.json()).includes("do-not-leak"), false);
});
