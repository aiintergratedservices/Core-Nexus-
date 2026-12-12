import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

const A2A_VERSION = "1.0";
export const A2A_PROTOCOL_VERSION = A2A_VERSION;
const CARD_PATH = "/.well-known/agent-card.json";
const MAX_CARD_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;

export function assertSafeA2AUrl(value, { allowLoopbackHttp = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("A valid absolute A2A URL is required"); }
  if (url.username || url.password) throw new Error("A2A URLs must not contain embedded credentials");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const loopback = host === "localhost" || host === "::1" || host === "127.0.0.1";
  const loopbackDev = allowLoopbackHttp && loopback && url.protocol === "http:";
  if (loopback && !loopbackDev) throw new Error("Loopback A2A endpoints are allowed only with explicit HTTP development mode");
  if (url.protocol !== "https:" && !loopbackDev) {
    throw new Error("A2A remote connections require HTTPS; HTTP is allowed only for explicitly enabled loopback development");
  }
  if (host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal")) {
    if (!loopbackDev) throw new Error("Local hostnames are not allowed for remote A2A connections");
  }
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    const privateAddress = a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    if (privateAddress && !loopbackDev) throw new Error("Private IP literals are not allowed for remote A2A connections");
  }
  if (family === 6 && (host === "::" || host === "::1" || host.startsWith("::ffff:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb"))) {
    if (!loopbackDev) throw new Error("Private IPv6 literals are not allowed for remote A2A connections");
  }
  url.hash = "";
  return url;
}

function responseTooLarge() { return Object.assign(new Error("A2A response exceeds the configured size limit"), { code: "A2A_RESPONSE_TOO_LARGE" }); }

export async function readBoundedA2AJson(response, maxBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw responseTooLarge();
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw responseTooLarge();
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw responseTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function validateA2AAgentCard(card) {
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("A2A Agent Card must be a JSON object");
  for (const field of ["name", "description", "version"]) {
    if (typeof card[field] !== "string" || !card[field].trim()) throw new Error(`A2A Agent Card is missing required field: ${field}`);
  }
  if (!Array.isArray(card.supportedInterfaces) || card.supportedInterfaces.length === 0) {
    throw new Error("A2A Agent Card must declare at least one supported interface");
  }
  if (!Array.isArray(card.defaultInputModes) || !Array.isArray(card.defaultOutputModes)) {
    throw new Error("A2A Agent Card must declare default input and output modes");
  }
  return card;
}

function chooseHttpJsonInterface(card, { allowCrossOriginInterface = false, cardOrigin, allowLoopbackHttp = false } = {}) {
  for (const entry of card.supportedInterfaces) {
    if (entry?.protocolBinding !== "HTTP+JSON" || entry.protocolVersion !== A2A_VERSION) continue;
    const url = assertSafeA2AUrl(entry.url, { allowLoopbackHttp });
    if (url.search) throw new Error("A2A interface URLs must not embed query parameters or credentials");
    if (!allowCrossOriginInterface && cardOrigin && url.origin !== cardOrigin) {
      throw new Error("A2A interface origin differs from the Agent Card origin; explicit cross-origin approval is required");
    }
    return { ...entry, url: url.toString() };
  }
  throw Object.assign(new Error("Agent does not expose a supported A2A 1.0 HTTP+JSON interface"), { code: "A2A_UNSUPPORTED_BINDING" });
}

export function validateA2AAuthorization(authorization) {
  if (authorization === undefined || authorization === null || authorization === "") return undefined;
  if (typeof authorization !== "string" || authorization.length > 4096 || /[\r\n]/.test(authorization)) {
    throw new TypeError("A2A authorization must be a bounded single-line header value");
  }
  return authorization;
}

export function getA2AAgentCardUrl(origin) {
  const url = assertSafeA2AUrl(origin);
  return new URL(CARD_PATH, url.origin).toString();
}

/**
 * A2A 1.0 HTTP+JSON client. It only sends owner-selected text and never reads
 * agent memory, provider credentials, or private context on its own.
 */
export class A2AHttpJsonClient {
  constructor({
    agentCard,
    selectedInterface,
    authorization,
    fetchImpl = globalThis.fetch,
    timeoutMs = 15_000,
    maxResponseBytes = MAX_RESPONSE_BYTES,
    allowLoopbackHttp = false
  }) {
    this.agentCard = validateA2AAgentCard(agentCard);
    const selected = selectedInterface ?? chooseHttpJsonInterface(agentCard, { allowLoopbackHttp });
    if (selected.protocolBinding !== "HTTP+JSON" || selected.protocolVersion !== A2A_VERSION) throw new Error("Only A2A 1.0 HTTP+JSON interfaces are supported by this client");
    const selectedUrl = assertSafeA2AUrl(selected.url, { allowLoopbackHttp });
    if (selectedUrl.search) throw new Error("A2A interface URLs must not embed query parameters or credentials");
    this.interface = { ...selected, url: selectedUrl.toString() };
    this.baseUrl = assertSafeA2AUrl(this.interface.url, { allowLoopbackHttp });
    this.authorization = validateA2AAuthorization(authorization);
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.maxResponseBytes = maxResponseBytes;
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new RangeError("timeoutMs must be between 100 and 120000");
    if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 5 * 1024 * 1024) throw new RangeError("maxResponseBytes must be between 1024 and 5242880");
    if (Array.isArray(agentCard.security) && agentCard.security.length > 0 && !this.authorization) {
      throw Object.assign(new Error("This A2A Agent Card declares authentication requirements; configure an owner-approved credential first"), { code: "A2A_AUTH_REQUIRED" });
    }
  }

  static async discover(cardUrl, options = {}) {
    const url = assertSafeA2AUrl(cardUrl, { allowLoopbackHttp: options.allowLoopbackHttp });
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const maxCardBytes = options.maxCardBytes ?? MAX_CARD_BYTES;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new RangeError("timeoutMs must be between 100 and 120000");
    if (!Number.isInteger(maxCardBytes) || maxCardBytes < 1024 || maxCardBytes > 1024 * 1024) throw new RangeError("maxCardBytes must be between 1024 and 1048576");
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("A2A discovery timed out")), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/a2a+json, application/json", ...(options.authorization ? { authorization: validateA2AAuthorization(options.authorization) } : {}) },
        redirect: "error",
        signal: controller.signal
      });
      if (!response.ok) throw Object.assign(new Error(`A2A Agent Card request failed with HTTP ${response.status}`), { code: "A2A_DISCOVERY_FAILED", status: response.status });
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (!/application\/(a2a\+)?json/i.test(contentType)) throw new Error("A2A Agent Card response must use a JSON content type");
      const card = validateA2AAgentCard(await readBoundedA2AJson(response, maxCardBytes));
      if (Array.isArray(card.signatures) && card.signatures.length > 0) {
        if (typeof options.verifyAgentCard !== "function") {
          throw Object.assign(new Error("Signed A2A Agent Card requires an explicit signature verifier"), { code: "A2A_CARD_SIGNATURE_UNVERIFIED" });
        }
        const verified = await options.verifyAgentCard(card);
        if (verified !== true) throw Object.assign(new Error("A2A Agent Card signature verification failed"), { code: "A2A_CARD_SIGNATURE_INVALID" });
      }
      const selectedInterface = chooseHttpJsonInterface(card, {
        allowCrossOriginInterface: options.allowCrossOriginInterface === true,
        cardOrigin: url.origin, allowLoopbackHttp: options.allowLoopbackHttp === true
      });
      return new A2AHttpJsonClient({ ...options, agentCard: card, selectedInterface, fetchImpl });
    } finally {
      clearTimeout(timer);
    }
  }

  async #request(path, { method = "GET", body, signal } = {}) {
    const base = new URL(this.baseUrl.toString().endsWith("/") ? this.baseUrl.toString() : this.baseUrl.toString() + "/");
    const url = new URL("./" + path.replace(/^\/+/, ""), base);
    assertSafeA2AUrl(url.toString(), { allowLoopbackHttp: this.baseUrl.protocol === "http:" });
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("A2A request timed out")), this.timeoutMs);
    const headers = {
      accept: "application/a2a+json, application/json",
      "A2A-Version": A2A_VERSION
    };
    if (body !== undefined) headers["content-type"] = "application/a2a+json";
    if (this.authorization) headers.authorization = this.authorization;
    try {
      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: controller.signal
      });
      if (!response.ok) throw Object.assign(new Error(`A2A request failed with HTTP ${response.status}`), { code: "A2A_HTTP_ERROR", status: response.status });
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (!/application\/(a2a\+)?json/i.test(contentType)) throw new Error("A2A response must use a JSON content type");
      return await readBoundedA2AJson(response, this.maxResponseBytes);
    } catch (error) {
      if (controller.signal.aborted) throw Object.assign(new Error("A2A request was cancelled or timed out"), { code: "A2A_REQUEST_ABORTED" });
      if (error?.code) throw error;
      throw Object.assign(new Error("A2A request failed; response details were withheld"), { code: "A2A_REQUEST_FAILED" });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  async sendMessage(text, { taskId, contextId, signal } = {}) {
    if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES) {
      throw new TypeError("A2A message text must be non-empty and no larger than 64 KiB");
    }
    if (!this.agentCard.defaultInputModes.includes("text/plain")) {
      throw Object.assign(new Error("This A2A agent does not advertise text/plain input"), { code: "A2A_TEXT_INPUT_UNSUPPORTED" });
    }
    if (taskId !== undefined && (typeof taskId !== "string" || !taskId.trim() || taskId.length > 256)) throw new TypeError("taskId is invalid");
    if (contextId !== undefined && (typeof contextId !== "string" || !contextId.trim() || contextId.length > 256)) throw new TypeError("contextId is invalid");
    const message = {
      messageId: randomUUID(),
      role: "ROLE_USER",
      parts: [{ text }],
      ...(taskId ? { taskId } : {}),
      ...(contextId ? { contextId } : {})
    };
    const request = {
      ...(this.interface.tenant ? { tenant: this.interface.tenant } : {}),
      message
    };
    const result = await this.#request("message:send", { method: "POST", body: request, signal });
    if (!result || typeof result !== "object" || (!result.task && !result.message)) {
      throw Object.assign(new Error("A2A response did not contain a task or message"), { code: "A2A_INVALID_RESPONSE" });
    }
    return result;
  }

  async getTask(taskId, { historyLength = 0, signal } = {}) {
    if (typeof taskId !== "string" || !taskId.trim() || taskId.length > 256) throw new TypeError("taskId is invalid");
    if (!Number.isInteger(historyLength) || historyLength < 0 || historyLength > 100) throw new RangeError("historyLength must be between 0 and 100");
    const query = new URLSearchParams({ historyLength: String(historyLength) });
    if (this.interface.tenant) query.set("tenant", this.interface.tenant);
    return this.#request(`tasks/${encodeURIComponent(taskId)}?${query}`, { signal });
  }

  async cancelTask(taskId, { signal } = {}) {
    if (typeof taskId !== "string" || !taskId.trim() || taskId.length > 256) throw new TypeError("taskId is invalid");
    const body = this.interface.tenant ? { tenant: this.interface.tenant } : {};
    return this.#request(`tasks/${encodeURIComponent(taskId)}:cancel`, { method: "POST", body, signal });
  }
}

export const A2A_HTTP_JSON_VERSION = A2A_VERSION;
