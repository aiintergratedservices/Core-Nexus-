import test from "node:test";
import assert from "node:assert/strict";
import {
  CREDENTIAL_PATTERN,
  MAX_RESPONSE_BYTES,
  detectNewMessages,
  detectStaleTasks,
  emptyState,
  isRetryableStatus,
  parseSession,
  runRelayCycle,
  shouldWarnCredentialExpiry,
  validateConfig,
  type RelayConfig,
  type RelayFetch,
  type RelayMessage,
  type RelayTask,
} from "../src/relay.js";

const CANARY = `cnx_agent_${"C".repeat(43)}`;
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const VALID_CONFIG: RelayConfig = {
  apiBaseUrl: "https://api.example.invalid",
  credential: CANARY,
  timeoutMs: 15000,
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function sessionJson(expiresInMs: number): Record<string, unknown> {
  return {
    agent: {
      credentialId: "88888888-8888-4888-8888-888888888888",
      projectId: "44444444-4444-4444-8444-444444444444",
      participantId: "33333333-3333-4333-8333-333333333333",
      displayName: "Relay",
      role: "contributor",
      scopes: ["room.read", "room.message.write"],
      expiresAt: iso(NOW + expiresInMs),
    },
  };
}

function task(overrides: Partial<RelayTask> = {}): RelayTask {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    project_id: "44444444-4444-4444-8444-444444444444",
    purpose: "Draft a summary",
    input: "Summarize the room.",
    status: "queued",
    failure_code: null,
    expires_at: iso(NOW + 60 * 60 * 1000),
    created_at: iso(NOW - 60 * 60 * 1000),
    claimed_at: null,
    run_at: null,
    ...overrides,
  };
}

function message(overrides: Partial<RelayMessage> = {}): RelayMessage {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    project_id: "44444444-4444-4444-8444-444444444444",
    participant_id: "33333333-3333-4333-8333-333333333333",
    kind: "human",
    content: "Hello.",
    created_at: iso(NOW - 60 * 1000),
    ...overrides,
  };
}

interface StubOptions {
  sessionStatus?: number;
  sessionBody?: unknown;
  messages?: RelayMessage[];
  tasks?: RelayTask[];
  failFetch?: (url: string) => Error | null;
  bigBody?: boolean;
  redirectOn?: string;
}

/** Injected fetch stub: no network, records every call and posted body. */
function makeStub(options: StubOptions = {}): {
  fetchFn: RelayFetch;
  calls: Array<{ url: string; method: string; body?: string }>;
  posts: string[];
} {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const posts: string[] = [];
  const fetchFn: RelayFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    const fail = options.failFetch?.(url);
    if (fail) throw fail;
    const path = new URL(url).pathname;
    if (options.redirectOn !== undefined && path === options.redirectOn) {
      return { status: 302, text: async () => "" };
    }
    if (options.bigBody === true) {
      return { status: 200, text: async () => "x".repeat(MAX_RESPONSE_BYTES + 1) };
    }
    if (path === "/api/v1/agent/session") {
      const status = options.sessionStatus ?? 200;
      return { status, text: async () => JSON.stringify(options.sessionBody ?? sessionJson(10 * 24 * 60 * 60 * 1000)) };
    }
    if (path === "/api/v1/agent/relay/check-in") {
      return { status: 200, text: async () => JSON.stringify({ presence: { status: "idle", leaseExpiresAt: iso(NOW + 15 * 60 * 1000) }, nextPollAfterSeconds: 300 }) };
    }
    if (path === "/api/v1/agent/messages" && init.method === "GET") {
      return { status: 200, text: async () => JSON.stringify({ messages: options.messages ?? [] }) };
    }
    if (path === "/api/v1/agent/messages" && init.method === "POST") {
      const content = JSON.parse(init.body ?? "{}") as { content?: string };
      posts.push(content.content ?? "");
      return { status: 201, text: async () => JSON.stringify({ messageId: "99999999-9999-4999-8999-999999999999" }) };
    }
    if (path === "/api/v1/agent/tasks") {
      return { status: 200, text: async () => JSON.stringify({ tasks: options.tasks ?? [] }) };
    }
    throw new Error(`Unexpected relay request: ${init.method} ${url}`);
  };
  return { fetchFn, calls, posts };
}

const noSleep = async (_ms: number): Promise<void> => {};

test("config validation rejects non-HTTPS origins, paths, queries, userinfo, malformed credentials, and bad timeouts", () => {
  assert.equal(CREDENTIAL_PATTERN.test(CANARY), true);
  assert.equal(validateConfig({ apiBaseUrl: "http://api.example.invalid", credential: CANARY }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://api.example.invalid/path", credential: CANARY }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://api.example.invalid?x=1", credential: CANARY }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://user@api.example.invalid", credential: CANARY }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://api.example.invalid", credential: "cnx_agent_short" }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://api.example.invalid", credential: CANARY, timeoutMs: 0 }), null);
  assert.equal(validateConfig({ apiBaseUrl: "https://api.example.invalid", credential: CANARY, timeoutMs: 61_000 }), null);
  assert.notEqual(validateConfig({ apiBaseUrl: "https://api.example.invalid", credential: CANARY }), null);
  assert.notEqual(validateConfig({ apiBaseUrl: "https://api.example.invalid/", credential: CANARY }), null);
});

test("credential never appears in any cycle output, error, or posted message", async () => {
  const { fetchFn, posts } = makeStub({
    failFetch: (url) => url.includes("/agent/session") ? new Error("boom") : null,
  });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(result).includes(CANARY), false);
  assert.equal(JSON.stringify(posts).includes(CANARY), false);
  assert.equal(result.errorCode, "network_error");
});

test("watermark diffing finds new messages by id, not by time alone", () => {
  const messages = [
    message({ id: "m1", created_at: iso(NOW - 3000) }),
    message({ id: "m2", created_at: iso(NOW - 2000) }),
    message({ id: "m3", created_at: iso(NOW - 1000) }),
  ];
  assert.deepEqual(detectNewMessages(messages, null).map((m) => m.id), ["m1", "m2", "m3"]);
  assert.deepEqual(detectNewMessages(messages, "m2").map((m) => m.id), ["m3"]);
  assert.deepEqual(detectNewMessages(messages, "m3"), []);
  // Out-of-order created_at: id still decides.
  const shuffled = [messages[2], messages[0], messages[1]];
  assert.deepEqual(detectNewMessages(shuffled, "m1").map((m) => m.id), ["m2"]);
});

test("stale-task detection: queued older than 30 min is stale; recent, claimed, expired, and not-yet-due tasks are not", () => {
  const tasks = [
    task({ id: "stale-1" }),
    task({ id: "recent-1", created_at: iso(NOW - 10 * 60 * 1000) }),
    task({ id: "claimed-1", status: "claimed", claimed_at: iso(NOW - 50 * 60 * 1000) }),
    task({ id: "expired-1", expires_at: iso(NOW - 1000) }),
    task({ id: "future-1", run_at: iso(NOW + 60 * 60 * 1000) }),
    task({ id: "due-1", run_at: iso(NOW - 60 * 60 * 1000) }),
  ];
  assert.deepEqual(detectStaleTasks(tasks, NOW).map((t) => t.id), ["stale-1", "due-1"]);
});

test("stale-task nudge is posted once per task per 6 h across cycles", async () => {
  const stub = makeStub({ tasks: [task({ expires_at: iso(NOW + 24 * 60 * 60 * 1000) })] });
  const first = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(first.ok, true);
  assert.equal(stub.posts.length, 1);
  assert.match(stub.posts[0], /has been queued for 1 hour without a claim/);
  assert.equal(stub.posts[0].includes(CANARY), false);
  const second = await runRelayCycle(VALID_CONFIG, first.nextState, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW + 60 * 60 * 1000 });
  assert.equal(second.ok, true);
  assert.equal(stub.posts.length, 1);
  const third = await runRelayCycle(VALID_CONFIG, first.nextState, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW + 7 * 60 * 60 * 1000 });
  assert.equal(third.ok, true);
  assert.equal(stub.posts.length, 2);
});

test("credential-expiry warning fires at 72 h or less, once per 24 h, never above 72 h", async () => {
  assert.equal(shouldWarnCredentialExpiry(iso(NOW + 71 * 60 * 60 * 1000), NOW), true);
  assert.equal(shouldWarnCredentialExpiry(iso(NOW + 73 * 60 * 60 * 1000), NOW), false);
  assert.equal(shouldWarnCredentialExpiry(iso(NOW - 1000), NOW), false);
  const stub = makeStub({ sessionBody: sessionJson(48 * 60 * 60 * 1000) });
  const first = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(stub.posts.length, 1);
  assert.match(stub.posts[0], /expires within 72 hours/);
  const second = await runRelayCycle(VALID_CONFIG, first.nextState, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW + 60 * 60 * 1000 });
  assert.equal(stub.posts.length, 1);
  assert.equal(second.ok, true);
});

test("retry classification: network error, 5xx, and 429 are retryable; 4xx other than 429 is terminal", () => {
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(403), false);
  assert.equal(isRetryableStatus(404), false);
});

test("a 401 from the session check is fatal: no retry, no post, run fails", async () => {
  const stub = makeStub({ sessionStatus: 401, sessionBody: { error: { code: "INVALID_AGENT_CREDENTIAL" } } });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.fatal, true);
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.posts.length, 0);
});

test("a redirect is treated as failure and never followed", async () => {
  const stub = makeStub({ redirectOn: "/api/v1/agent/session" });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "redirect");
  assert.equal(stub.calls.filter((c) => c.url.includes("/agent/session")).length, 1);
});

test("an over-cap response is invalid_response and posts nothing", async () => {
  const stub = makeStub({ bigBody: true });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "invalid_response");
  assert.equal(stub.posts.length, 0);
});

test("a failed check-in does not fail the cycle: presence is best-effort", async () => {
  const stub = makeStub({
    failFetch: (url) => url.includes("/relay/check-in") ? new Error("boom") : null,
  });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, true);
  assert.notEqual(result.session, null);
});

test("no message is posted on an uneventful successful cycle", async () => {
  const stub = makeStub({ messages: [message()], tasks: [] });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, true);
  assert.equal(stub.posts.length, 0);
  assert.equal(result.newMessages.length, 1);
  assert.notEqual(result.nextState.lastSeenMessageId, null);
});

test("a recovery notice is posted exactly once after at least 3 consecutive failures", async () => {
  const stub = makeStub({});
  const failed = { ...emptyState(), consecutiveFailures: 3 };
  const result = await runRelayCycle(VALID_CONFIG, failed, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, true);
  assert.equal(stub.posts.length, 1);
  assert.match(stub.posts[0], /recovered after 3 failed cycles/);
  assert.equal(result.nextState.consecutiveFailures, 0);
  const twoFailures = { ...emptyState(), consecutiveFailures: 2 };
  const stub2 = makeStub({});
  const noNotice = await runRelayCycle(VALID_CONFIG, twoFailures, { fetchFn: stub2.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(noNotice.ok, true);
  assert.equal(stub2.posts.length, 0);
});

test("a failed cycle leaves the watermark unchanged so the next cycle re-reads", async () => {
  const stub = makeStub({
    messages: [message()],
    failFetch: (url) => url.includes("/agent/tasks") ? new Error("boom") : null,
  });
  const state = { ...emptyState(), lastSeenMessageId: "old-id", lastSeenMessageAt: iso(NOW - 3600 * 1000) };
  const result = await runRelayCycle(VALID_CONFIG, state, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.nextState.lastSeenMessageId, "old-id");
  assert.equal(result.nextState.consecutiveFailures, 1);
});

test("the cursor is passed to the messages endpoint when a watermark exists", async () => {
  const stub = makeStub({ messages: [] });
  const state = { ...emptyState(), lastSeenMessageId: "m9", lastSeenMessageAt: iso(NOW - 60000) };
  await runRelayCycle(VALID_CONFIG, state, { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  const messagesCall = stub.calls.find((c) => c.url.includes("/agent/messages") && c.method === "GET");
  assert.ok(messagesCall !== undefined);
  assert.match(messagesCall.url, /afterCreatedAt=/);
  assert.match(messagesCall.url, /afterId=m9/);
});

test("cold start acts only on messages newer than 24 h", async () => {
  const old = message({ id: "old-1", created_at: iso(NOW - 25 * 60 * 60 * 1000) });
  const fresh = message({ id: "fresh-1", created_at: iso(NOW - 60 * 1000) });
  const stub = makeStub({ messages: [old, fresh] });
  const result = await runRelayCycle(VALID_CONFIG, emptyState(), { fetchFn: stub.fetchFn, sleepFn: noSleep, nowMs: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.newMessages.map((m) => m.id), ["fresh-1"]);
  // The watermark still advances past the old message so it is not re-read.
  assert.equal(result.nextState.lastSeenMessageId, "fresh-1");
});

test("session parsing rejects malformed agent payloads", () => {
  assert.equal(parseSession({}), null);
  assert.equal(parseSession({ agent: { displayName: "Relay" } }), null);
  assert.notEqual(parseSession(sessionJson(1000)), null);
});
