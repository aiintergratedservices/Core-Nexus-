import { randomUUID } from "node:crypto";
import {
  A2A_PROTOCOL_VERSION,
  assertSafeA2AUrl,
  readBoundedA2AJson,
  validateA2AAgentCard,
  validateA2AAuthorization
} from "./http-json-client.mjs";

const MAX_CARD_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;
const WELL_KNOWN_CARD_PATH = "/.well-known/agent-card.json";

function selectJsonRpcInterface(card, { cardOrigin, allowCrossOriginInterface = false, allowLoopbackHttp = false } = {}) {
  for (const entry of card.supportedInterfaces) {
    if (entry?.protocolBinding !== "JSONRPC" || entry.protocolVersion !== A2A_PROTOCOL_VERSION) continue;
    const url = assertSafeA2AUrl(entry.url, { allowLoopbackHttp });
    if (url.search) throw new Error("A2A JSON-RPC interface URLs must not embed query parameters or credentials");
    if (!allowCrossOriginInterface && cardOrigin && url.origin !== cardOrigin) {
      throw new Error("A2A JSON-RPC interface origin differs from the Agent Card origin; explicit cross-origin approval is required");
    }
    return { ...entry, url: url.toString() };
  }
  throw Object.assign(new Error("Agent does not expose a supported A2A 1.0 JSON-RPC interface"), { code: "A2A_UNSUPPORTED_BINDING" });
}

function validateId(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 256) throw new TypeError(`${label} is invalid`);
  return value;
}

function boundedJsonBytes(value, label) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { throw new TypeError(`${label} must be JSON serializable`); }
  if (serialized === undefined) throw new TypeError(`${label} must be JSON serializable`);
  return Buffer.byteLength(serialized, "utf8");
}

export function getA2AJsonRpcAgentCardUrl(origin) {
  const url = assertSafeA2AUrl(origin);
  return new URL(WELL_KNOWN_CARD_PATH, url.origin).toString();
}

/** A2A 1.0 JSON-RPC 2.0 over HTTPS. Streaming/SSE is intentionally separate. */
export class A2AJsonRpcClient {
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
    const selected = selectedInterface ?? selectJsonRpcInterface(agentCard, { allowLoopbackHttp });
    if (selected.protocolBinding !== "JSONRPC" || selected.protocolVersion !== A2A_PROTOCOL_VERSION) {
      throw new Error("Only A2A 1.0 JSON-RPC interfaces are supported by this client");
    }
    const endpoint = assertSafeA2AUrl(selected.url, { allowLoopbackHttp });
    if (endpoint.search) throw new Error("A2A JSON-RPC interface URLs must not embed query parameters or credentials");
    this.interface = { ...selected, url: endpoint.toString() };
    this.endpoint = endpoint;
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
    if (this.interface.tenant !== undefined && (typeof this.interface.tenant !== "string" || this.interface.tenant.length > 256)) {
      throw new TypeError("A2A interface tenant is invalid");
    }
  }

  static async discover(cardUrl, options = {}) {
    const url = assertSafeA2AUrl(cardUrl, { allowLoopbackHttp: options.allowLoopbackHttp === true });
    const timeoutMs = options.timeoutMs ?? 15_000;
    const maxCardBytes = options.maxCardBytes ?? MAX_CARD_BYTES;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new RangeError("timeoutMs must be between 100 and 120000");
    if (!Number.isInteger(maxCardBytes) || maxCardBytes < 1024 || maxCardBytes > 1024 * 1024) throw new RangeError("maxCardBytes must be between 1024 and 1048576");
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("A2A discovery timed out")), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json", ...(options.authorization ? { authorization: validateA2AAuthorization(options.authorization) } : {}) },
        redirect: "error",
        signal: controller.signal
      });
      if (!response.ok) throw Object.assign(new Error(`A2A Agent Card request failed with HTTP ${response.status}`), { code: "A2A_DISCOVERY_FAILED", status: response.status });
      if (!/application\/json/i.test(response.headers?.get?.("content-type") ?? "")) {
        throw new Error("A2A JSON-RPC Agent Card response must use application/json");
      }
      const card = validateA2AAgentCard(await readBoundedA2AJson(response, maxCardBytes));
      if (Array.isArray(card.signatures) && card.signatures.length > 0) {
        if (typeof options.verifyAgentCard !== "function") {
          throw Object.assign(new Error("Signed A2A Agent Card requires an explicit signature verifier"), { code: "A2A_CARD_SIGNATURE_UNVERIFIED" });
        }
        if (await options.verifyAgentCard(card) !== true) {
          throw Object.assign(new Error("A2A Agent Card signature verification failed"), { code: "A2A_CARD_SIGNATURE_INVALID" });
        }
      }
      const selectedInterface = selectJsonRpcInterface(card, {
        cardOrigin: url.origin,
        allowCrossOriginInterface: options.allowCrossOriginInterface === true,
        allowLoopbackHttp: options.allowLoopbackHttp === true
      });
      return new A2AJsonRpcClient({ ...options, agentCard: card, selectedInterface, fetchImpl });
    } finally {
      clearTimeout(timer);
    }
  }

  async #rpc(method, params, { signal } = {}) {
    const id = randomUUID();
    const envelope = { jsonrpc: "2.0", id, method, params };
    if (boundedJsonBytes(envelope, "A2A JSON-RPC request") > MAX_REQUEST_BYTES) {
      throw new Error("A2A JSON-RPC request exceeds the 64 KiB input limit");
    }
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("A2A JSON-RPC request timed out")), this.timeoutMs);
    const headers = {
      accept: "application/json",
      "content-type": "application/json",
      "A2A-Version": A2A_PROTOCOL_VERSION
    };
    if (this.authorization) headers.authorization = this.authorization;
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(envelope),
        redirect: "error",
        signal: controller.signal
      });
      if (!response.ok) throw Object.assign(new Error(`A2A JSON-RPC request failed with HTTP ${response.status}`), { code: "A2A_HTTP_ERROR", status: response.status });
      if (!/application\/json/i.test(response.headers?.get?.("content-type") ?? "")) {
        throw Object.assign(new Error("A2A JSON-RPC response must use application/json"), { code: "A2A_INVALID_CONTENT_TYPE" });
      }
      const payload = await readBoundedA2AJson(response, this.maxResponseBytes);
      if (!payload || typeof payload !== "object" || payload.jsonrpc !== "2.0" || payload.id !== id) {
        throw Object.assign(new Error("A2A JSON-RPC response envelope is invalid"), { code: "A2A_INVALID_JSONRPC_RESPONSE" });
      }
      if (Object.hasOwn(payload, "error")) {
        const rpcError = payload.error;
        throw Object.assign(new Error("A2A JSON-RPC peer returned an error"), {
          code: "A2A_JSONRPC_ERROR",
          rpcCode: Number.isInteger(rpcError?.code) ? rpcError.code : undefined
        });
      }
      if (!Object.hasOwn(payload, "result") || !payload.result || typeof payload.result !== "object" || Array.isArray(payload.result)) {
        throw Object.assign(new Error("A2A JSON-RPC response has no result object"), { code: "A2A_INVALID_JSONRPC_RESPONSE" });
      }
      return payload.result;
    } catch (error) {
      if (controller.signal.aborted) throw Object.assign(new Error("A2A JSON-RPC request was cancelled or timed out"), { code: "A2A_REQUEST_ABORTED" });
      if (error?.code) throw error;
      throw Object.assign(new Error("A2A JSON-RPC request failed; response details were withheld"), { code: "A2A_REQUEST_FAILED" });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  async sendMessage(text, { taskId, contextId, signal } = {}) {
    if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text, "utf8") > MAX_REQUEST_BYTES) {
      throw new TypeError("A2A message text must be non-empty and no larger than 64 KiB");
    }
    if (!this.agentCard.defaultInputModes.includes("text/plain")) {
      throw Object.assign(new Error("This A2A agent does not advertise text/plain input"), { code: "A2A_TEXT_INPUT_UNSUPPORTED" });
    }
    if (taskId !== undefined) validateId(taskId, "taskId");
    if (contextId !== undefined) validateId(contextId, "contextId");
    const params = {
      ...(this.interface.tenant ? { tenant: this.interface.tenant } : {}),
      message: {
        messageId: randomUUID(),
        role: "ROLE_USER",
        parts: [{ text }],
        ...(taskId ? { taskId } : {}),
        ...(contextId ? { contextId } : {})
      },
      configuration: {
        acceptedOutputModes: ["text/plain"],
        returnImmediately: true
      }
    };
    const result = await this.#rpc("SendMessage", params, { signal });
    const hasTask = result.task !== undefined;
    const hasMessage = result.message !== undefined;
    if (hasTask === hasMessage) throw Object.assign(new Error("A2A SendMessage result must contain exactly one task or message"), { code: "A2A_INVALID_RESPONSE" });
    if (hasTask && typeof result.task?.id !== "string") throw Object.assign(new Error("A2A SendMessage task result is invalid"), { code: "A2A_INVALID_RESPONSE" });
    if (hasMessage && typeof result.message?.messageId !== "string") throw Object.assign(new Error("A2A SendMessage message result is invalid"), { code: "A2A_INVALID_RESPONSE" });
    return result;
  }

  async getTask(taskId, { historyLength = 0, signal } = {}) {
    validateId(taskId, "taskId");
    if (!Number.isInteger(historyLength) || historyLength < 0 || historyLength > 100) throw new RangeError("historyLength must be between 0 and 100");
    const result = await this.#rpc("GetTask", {
      ...(this.interface.tenant ? { tenant: this.interface.tenant } : {}),
      id: taskId,
      historyLength
    }, { signal });
    if (typeof result.id !== "string") throw Object.assign(new Error("A2A GetTask result is invalid"), { code: "A2A_INVALID_RESPONSE" });
    return result;
  }

  async cancelTask(taskId, { signal } = {}) {
    validateId(taskId, "taskId");
    const result = await this.#rpc("CancelTask", {
      ...(this.interface.tenant ? { tenant: this.interface.tenant } : {}),
      id: taskId
    }, { signal });
    if (typeof result.id !== "string") throw Object.assign(new Error("A2A CancelTask result is invalid"), { code: "A2A_INVALID_RESPONSE" });
    return result;
  }

  async listTasks({ contextId, status, pageSize = 20, pageToken, historyLength, statusTimestampAfter, includeArtifacts, signal } = {}) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new RangeError("pageSize must be between 1 and 100");
    if (contextId !== undefined) validateId(contextId, "contextId");
    if (status !== undefined && (typeof status !== "string" || status.length > 64)) throw new TypeError("status is invalid");
    if (pageToken !== undefined && (typeof pageToken !== "string" || pageToken.length > 512)) throw new TypeError("pageToken is invalid");
    if (historyLength !== undefined && (!Number.isInteger(historyLength) || historyLength < 0 || historyLength > 100)) throw new RangeError("historyLength must be between 0 and 100");
    if (statusTimestampAfter !== undefined && (typeof statusTimestampAfter !== "string" || !Number.isFinite(Date.parse(statusTimestampAfter)))) throw new TypeError("statusTimestampAfter must be an ISO date-time");
    if (includeArtifacts !== undefined && typeof includeArtifacts !== "boolean") throw new TypeError("includeArtifacts must be boolean");
    const result = await this.#rpc("ListTasks", {
      ...(this.interface.tenant ? { tenant: this.interface.tenant } : {}),
      ...(contextId ? { contextId } : {}),
      ...(status ? { status } : {}),
      pageSize,
      ...(pageToken ? { pageToken } : {}),
      ...(historyLength !== undefined ? { historyLength } : {}),
      ...(statusTimestampAfter ? { statusTimestampAfter } : {}),
      ...(includeArtifacts !== undefined ? { includeArtifacts } : {})
    }, { signal });
    if (!Array.isArray(result.tasks) || typeof result.nextPageToken !== "string" || !Number.isInteger(result.pageSize) || !Number.isInteger(result.totalSize)) {
      throw Object.assign(new Error("A2A ListTasks result is invalid"), { code: "A2A_INVALID_RESPONSE" });
    }
    return result;
  }
}

export const A2A_JSONRPC_VERSION = A2A_PROTOCOL_VERSION;
