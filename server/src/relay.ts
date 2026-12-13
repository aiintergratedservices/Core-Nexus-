/**
 * Core Nexus durable relay — pure cycle logic (DRAFT, v1 watchdog scope).
 *
 * The relay runs AS an agent identity (one `cnx_agent_` credential). It can
 * read its own room messages and its own open tasks, and it can post room
 * messages. It cannot claim, complete, fail, or execute tasks — task
 * claim/complete stay owner-mediated (see docs/RELAY-DECISIONS.md Q6).
 * What it does: check credential health, diff new messages against a
 * watermark, detect stale queued tasks, and post transition-only notices.
 *
 * Transport rules are copied from the Kortana adapter
 * (adapters/kortana/core_nexus_client.py): HTTPS origin only, no redirects
 * (a redirect is a failure, never followed with the bearer), 15 s default
 * timeout, 512 KB response cap, sanitized errors that never include the
 * credential.
 *
 * Pure and injectable: all I/O goes through the `fetch` function and the
 * `sleep` function supplied by the caller, so `node:test` / `tsx --test`
 * can cover this file with stubs and no network.
 */

export const CREDENTIAL_PATTERN = /^cnx_agent_[A-Za-z0-9_-]{43}$/;
export const MAX_RESPONSE_BYTES = 512_000;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const STALE_TASK_AFTER_MS = 30 * 60 * 1000;
export const CREDENTIAL_WARNING_WITHIN_MS = 72 * 60 * 60 * 1000;
export const NUDGE_DEDUPE_MS = 6 * 60 * 60 * 1000;
export const WARNING_DEDUPE_MS = 24 * 60 * 60 * 1000;
export const COLD_START_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RECOVERY_AFTER_FAILURES = 3;
export const MAX_ATTEMPTS = 3;
export const RETRY_DELAYS_MS = [2000, 8000, 30000];

export type RelayFetch = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
  redirect: "manual";
  signal: AbortSignal;
}) => Promise<{
  status: number;
  text: () => Promise<string>;
}>;

export interface RelayConfig {
  apiBaseUrl: string;
  credential: string;
  timeoutMs: number;
}

export interface RelayState {
  lastSeenMessageId: string | null;
  lastSeenMessageAt: string | null;
  notifiedCredentialExpiryAt: string | null;
  nudgedTasks: Record<string, string>;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
}

export interface RelayMessage {
  id: string;
  project_id?: string;
  participant_id?: string;
  kind?: string;
  content?: string;
  created_at: string;
}

export interface RelayTask {
  id: string;
  project_id: string;
  purpose: string;
  input?: string;
  status: string;
  failure_code?: string | null;
  expires_at: string;
  created_at: string;
  claimed_at?: string | null;
  run_at?: string | null;
}

export interface RelaySession {
  credentialId: string;
  projectId: string;
  participantId: string;
  displayName: string;
  role: string;
  scopes: string[];
  expiresAt: string;
}

export interface RelayCycleResult {
  ok: boolean;
  fatal: boolean;
  errorCode: string | null;
  session: RelaySession | null;
  newMessages: RelayMessage[];
  staleTasks: RelayTask[];
  noticesPosted: string[];
  nextState: RelayState;
  requestsMade: number;
}

export function emptyState(): RelayState {
  return {
    lastSeenMessageId: null,
    lastSeenMessageAt: null,
    notifiedCredentialExpiryAt: null,
    nudgedTasks: {},
    consecutiveFailures: 0,
    lastSuccessAt: null,
  };
}

/** Fail closed: an invalid origin or credential means no network call. */
export function validateConfig(input: {
  apiBaseUrl: string;
  credential: string;
  timeoutMs?: number;
}): RelayConfig | null {
  let origin: URL;
  try {
    origin = new URL(input.apiBaseUrl);
  } catch {
    return null;
  }
  if (origin.protocol !== "https:" || !origin.hostname || origin.username ||
      origin.password || (origin.pathname !== "" && origin.pathname !== "/") ||
      origin.search || origin.hash) {
    return null;
  }
  if (!CREDENTIAL_PATTERN.test(input.credential)) return null;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) return null;
  return { apiBaseUrl: origin.origin, credential: input.credential, timeoutMs };
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function isRetryableErrorCode(code: string): boolean {
  return code === "network_error" || code === "timeout" || code === "http_5xx" ||
    code === "http_429" || code === "invalid_response";
}

/** Classify a failure without ever including request/response bodies. */
export function classifyFetchError(error: unknown): string {
  if (typeof error === "object" && error !== null && "name" in error &&
      (error as { name: unknown }).name === "TimeoutError") return "timeout";
  if (typeof error === "object" && error !== null && "code" in error &&
      typeof (error as { code: unknown }).code === "string") {
    const code = (error as { code: string }).code;
    if (code === "relay_http_error") return "http_error";
    return "network_error";
  }
  return "network_error";
}

async function readBoundedBody(response: {
  status: number;
  text: () => Promise<string>;
}): Promise<{ ok: true; json: unknown } | { ok: false; code: string }> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { ok: false, code: "invalid_response" };
  }
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    return { ok: false, code: "invalid_response" };
  }
  try {
    return { ok: true, json: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "invalid_response" };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One authenticated GET with retry. Returns the parsed JSON body, or a
 * sanitized error code (never a body, never the credential).
 * 3xx is a failure: redirects are never followed with the bearer.
 */
export async function relayGet(
  fetchFn: RelayFetch,
  sleepFn: (ms: number) => Promise<void>,
  config: RelayConfig,
  path: string,
  query: Record<string, string>,
): Promise<{ ok: true; json: unknown; requests: number } | { ok: false; code: string; status: number; requests: number }> {
  const url = new URL(config.apiBaseUrl + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  let requests = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    requests++;
    let response: { status: number; text: () => Promise<string> };
    try {
      response = await fetchFn(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${config.credential}`,
        },
        redirect: "manual",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      const code = classifyFetchError(error);
      if (attempt < MAX_ATTEMPTS - 1 && isRetryableErrorCode(code)) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code, status: 0, requests };
    }
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, code: "redirect", status: response.status, requests };
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code: response.status === 429 ? "http_429" : "http_5xx", status: response.status, requests };
    }
    if (response.status !== 200) {
      return { ok: false, code: "http_error", status: response.status, requests };
    }
    const body = await readBoundedBody(response);
    if (!body.ok) return { ok: false, code: body.code, status: response.status, requests };
    return { ok: true, json: body.json, requests };
  }
  return { ok: false, code: "network_error", status: 0, requests };
}

/** POST a room message (the relay's only write besides check-in). */
export async function relayPostMessage(
  fetchFn: RelayFetch,
  sleepFn: (ms: number) => Promise<void>,
  config: RelayConfig,
  content: string,
): Promise<{ ok: true; messageId: string; requests: number } | { ok: false; code: string; requests: number }> {
  let requests = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    requests++;
    let response: { status: number; text: () => Promise<string> };
    try {
      response = await fetchFn(config.apiBaseUrl + "/api/v1/agent/messages", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.credential}`,
        },
        body: JSON.stringify({ content }),
        redirect: "manual",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      const code = classifyFetchError(error);
      if (attempt < MAX_ATTEMPTS - 1 && isRetryableErrorCode(code)) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code, requests };
    }
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, code: "redirect", requests };
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code: response.status === 429 ? "http_429" : "http_5xx", requests };
    }
    if (response.status !== 201) {
      return { ok: false, code: "http_error", requests };
    }
    const body = await readBoundedBody(response);
    if (!body.ok || !isRecord(body.json) || typeof body.json.messageId !== "string") {
      return { ok: false, code: "invalid_response", requests };
    }
    return { ok: true, messageId: body.json.messageId, requests };
  }
  return { ok: false, code: "network_error", requests };
}

/** POST a presence check-in (self-scoped; writes only the caller's own row). */
export async function relayCheckIn(
  fetchFn: RelayFetch,
  sleepFn: (ms: number) => Promise<void>,
  config: RelayConfig,
  status: string,
  capabilities: Record<string, unknown>,
): Promise<{ ok: true; nextPollAfterSeconds: number; requests: number } | { ok: false; code: string; status: number; requests: number }> {
  let requests = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    requests++;
    let response: { status: number; text: () => Promise<string> };
    try {
      response = await fetchFn(config.apiBaseUrl + "/api/v1/agent/relay/check-in", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.credential}`,
        },
        body: JSON.stringify({ status, capabilities }),
        redirect: "manual",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      const code = classifyFetchError(error);
      if (attempt < MAX_ATTEMPTS - 1 && isRetryableErrorCode(code)) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code, status: 0, requests };
    }
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, code: "redirect", status: response.status, requests };
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { ok: false, code: response.status === 429 ? "http_429" : "http_5xx", status: response.status, requests };
    }
    if (response.status !== 200) {
      return { ok: false, code: "http_error", status: response.status, requests };
    }
    const body = await readBoundedBody(response);
    if (!body.ok || !isRecord(body.json)) {
      return { ok: false, code: "invalid_response", status: response.status, requests };
    }
    const hint = typeof body.json.nextPollAfterSeconds === "number" &&
      body.json.nextPollAfterSeconds >= 60 && body.json.nextPollAfterSeconds <= 3600
      ? body.json.nextPollAfterSeconds : 300;
    return { ok: true, nextPollAfterSeconds: hint, requests };
  }
  return { ok: false, code: "network_error", status: 0, requests };
}

/** New messages since the watermark, by id (never by time alone). */
export function detectNewMessages(
  messages: RelayMessage[],
  lastSeenMessageId: string | null,
): RelayMessage[] {
  if (lastSeenMessageId === null) return messages;
  const seenAt = messages.findIndex((message) => message.id === lastSeenMessageId);
  if (seenAt === -1) return messages;
  return messages.slice(seenAt + 1);
}

/** Stale queued tasks: queued, due (run_at passed or absent), older than the threshold, not expired. */
export function detectStaleTasks(
  tasks: RelayTask[],
  nowMs: number,
  thresholdMs: number = STALE_TASK_AFTER_MS,
): RelayTask[] {
  return tasks.filter((task) => {
    if (task.status !== "queued") return false;
    if (task.run_at !== null && task.run_at !== undefined &&
        Date.parse(task.run_at) > nowMs) return false;
    if (Date.parse(task.expires_at) <= nowMs) return false;
    return nowMs - Date.parse(task.created_at) >= thresholdMs;
  });
}

export function shouldWarnCredentialExpiry(expiresAt: string, nowMs: number): boolean {
  const remaining = Date.parse(expiresAt) - nowMs;
  return remaining > 0 && remaining <= CREDENTIAL_WARNING_WITHIN_MS;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

export function parseSession(json: unknown): RelaySession | null {
  if (!isRecord(json) || !isRecord(json.agent)) return null;
  const agent = json.agent;
  if (typeof agent.credentialId !== "string" || typeof agent.projectId !== "string" ||
      typeof agent.participantId !== "string" || typeof agent.displayName !== "string" ||
      typeof agent.role !== "string" || !Array.isArray(agent.scopes) ||
      typeof agent.expiresAt !== "string") return null;
  return {
    credentialId: agent.credentialId,
    projectId: agent.projectId,
    participantId: agent.participantId,
    displayName: agent.displayName,
    role: agent.role,
    scopes: agent.scopes as string[],
    expiresAt: agent.expiresAt,
  };
}

export function parseMessages(json: unknown): RelayMessage[] {
  if (!isRecord(json) || !Array.isArray(json.messages)) return [];
  return (json.messages as unknown[]).filter((item): item is RelayMessage =>
    isRecord(item) && typeof item.id === "string" &&
    typeof item.created_at === "string");
}

export function parseTasks(json: unknown): RelayTask[] {
  if (!isRecord(json) || !Array.isArray(json.tasks)) return [];
  return (json.tasks as unknown[]).filter((item): item is RelayTask =>
    isRecord(item) && typeof item.id === "string" &&
    typeof item.project_id === "string" && typeof item.purpose === "string" &&
    typeof item.status === "string" && typeof item.expires_at === "string" &&
    typeof item.created_at === "string");
}

export interface CycleDeps {
  fetchFn: RelayFetch;
  sleepFn: (ms: number) => Promise<void>;
  nowMs: number;
}

/**
 * One relay cycle. Never throws for API/transport failures: they are
 * reported in the result with a sanitized code. The credential never
 * appears in the result, in a notice, or in an error code.
 */
export async function runRelayCycle(
  config: RelayConfig,
  state: RelayState,
  deps: CycleDeps,
): Promise<RelayCycleResult> {
  const { fetchFn, sleepFn, nowMs } = deps;
  let requestsMade = 0;
  const noticesPosted: string[] = [];
  const fail = (
    code: string, fatal: boolean, consecutiveFailures: number,
  ): RelayCycleResult => ({
    ok: false, fatal, errorCode: code, session: null, newMessages: [],
    staleTasks: [], noticesPosted,
    nextState: { ...state, consecutiveFailures },
    requestsMade,
  });

  // 1. Credential health. A 401 here is fatal: do not retry with the same
  // credential, post nothing.
  const sessionRes = await relayGet(fetchFn, sleepFn, config, "/api/v1/agent/session", {});
  requestsMade += sessionRes.requests;
  if (!sessionRes.ok) {
    const fatal = sessionRes.status === 401;
    return fail(sessionRes.code, fatal, state.consecutiveFailures + 1);
  }
  const session = parseSession(sessionRes.json);
  if (session === null) return fail("invalid_response", false, state.consecutiveFailures + 1);

  // 2. Presence check-in (self-scoped). A failed check-in does not fail the
  // cycle: presence is best-effort, delivery is the point.
  const checkInRes = await relayCheckIn(fetchFn, sleepFn, config, "idle", {
    roomMessageRead: true,
    roomMessageWrite: session.scopes.includes("room.message.write"),
    taskVisibility: true,
    maxConcurrentTasks: 0,
  });
  requestsMade += checkInRes.requests;

  // 3. Messages, cursor-based when we have a watermark.
  const query: Record<string, string> = {};
  if (state.lastSeenMessageAt !== null && state.lastSeenMessageId !== null) {
    query.afterCreatedAt = state.lastSeenMessageAt;
    query.afterId = state.lastSeenMessageId;
  }
  const messagesRes = await relayGet(fetchFn, sleepFn, config, "/api/v1/agent/messages", query);
  requestsMade += messagesRes.requests;
  if (!messagesRes.ok) return fail(messagesRes.code, false, state.consecutiveFailures + 1);
  const allMessages = parseMessages(messagesRes.json);
  // With a server cursor the page is already "new"; without one, diff locally.
  const newMessages = query.afterId !== undefined
    ? allMessages
    : detectNewMessages(allMessages, state.lastSeenMessageId);
  const actionableMessages = state.lastSeenMessageId === null
    ? newMessages.filter((m) => nowMs - Date.parse(m.created_at) <= COLD_START_WINDOW_MS)
    : newMessages;

  // 4. Own open tasks.
  const tasksRes = await relayGet(fetchFn, sleepFn, config, "/api/v1/agent/tasks", {});
  requestsMade += tasksRes.requests;
  if (!tasksRes.ok) return fail(tasksRes.code, false, state.consecutiveFailures + 1);
  const tasks = parseTasks(tasksRes.json);
  const staleTasks = detectStaleTasks(tasks, nowMs);

  // 5. Transition-only notices. No per-cycle heartbeat spam.
  const nextState: RelayState = {
    ...state,
    consecutiveFailures: 0,
    lastSuccessAt: new Date(nowMs).toISOString(),
    nudgedTasks: { ...state.nudgedTasks },
  };
  if (actionableMessages.length > 0) {
    const last = actionableMessages[actionableMessages.length - 1];
    nextState.lastSeenMessageId = last.id;
    nextState.lastSeenMessageAt = last.created_at;
  } else if (allMessages.length > 0 && state.lastSeenMessageId === null) {
    const last = allMessages[allMessages.length - 1];
    nextState.lastSeenMessageId = last.id;
    nextState.lastSeenMessageAt = last.created_at;
  }

  if (state.consecutiveFailures >= RECOVERY_AFTER_FAILURES) {
    const post = await relayPostMessage(fetchFn, sleepFn, config,
      `Relay: recovered after ${state.consecutiveFailures} failed cycles. ` +
      `Credential for ${session.displayName} is valid again.`);
    requestsMade += post.requests;
    if (post.ok) noticesPosted.push("recovered");
  }

  if (shouldWarnCredentialExpiry(session.expiresAt, nowMs)) {
    const lastWarned = state.notifiedCredentialExpiryAt === null
      ? 0 : Date.parse(state.notifiedCredentialExpiryAt);
    if (nowMs - lastWarned >= WARNING_DEDUPE_MS) {
      const post = await relayPostMessage(fetchFn, sleepFn, config,
        `Relay: the agent credential for ${session.displayName} expires ` +
        `within 72 hours. Owner: re-issue the credential before it expires.`);
      requestsMade += post.requests;
      if (post.ok) {
        noticesPosted.push("credential-expiry");
        nextState.notifiedCredentialExpiryAt = new Date(nowMs).toISOString();
      }
    }
  }

  for (const task of staleTasks) {
    const lastNudged = nextState.nudgedTasks[task.id] === undefined
      ? 0 : Date.parse(nextState.nudgedTasks[task.id]);
    if (nowMs - lastNudged < NUDGE_DEDUPE_MS) continue;
    const age = formatAge(nowMs - Date.parse(task.created_at));
    const post = await relayPostMessage(fetchFn, sleepFn, config,
      `Relay: task ${shortId(task.id)} for ${session.displayName} has been ` +
      `queued for ${age} without a claim (purpose: ${task.purpose}). ` +
      `Owner: claim it from the app, or cancel it if it is no longer wanted.`);
    requestsMade += post.requests;
    if (post.ok) {
      noticesPosted.push(`stale-task:${shortId(task.id)}`);
      nextState.nudgedTasks[task.id] = new Date(nowMs).toISOString();
    }
  }

  return {
    ok: true, fatal: false, errorCode: null, session,
    newMessages: actionableMessages, staleTasks, noticesPosted,
    nextState, requestsMade,
  };
}
