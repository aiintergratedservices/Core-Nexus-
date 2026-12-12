import {
  A2A_PROTOCOL_VERSION,
  assertSafeA2AUrl,
  readBoundedA2AJson,
  validateA2AAgentCard,
  validateA2AAuthorization,
  A2AHttpJsonClient
} from "./http-json-client.mjs";
import { A2AJsonRpcClient } from "./json-rpc-client.mjs";

const MAX_CARD_BYTES = 256 * 1024;

/**
 * Discover one A2A 1.0 Agent Card and select the first supported interface
 * in the server's declared preference order, subject to owner endpoint policy.
 */
export async function connectA2AAgent(cardUrl, options = {}) {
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
    const headers = { accept: "application/a2a+json, application/json" };
    if (options.authorization) headers.authorization = validateA2AAuthorization(options.authorization);
    const response = await fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: controller.signal
    });
    if (!response.ok) throw Object.assign(new Error(`A2A Agent Card request failed with HTTP ${response.status}`), { code: "A2A_DISCOVERY_FAILED", status: response.status });
    if (!/application\/(a2a\+)?json/i.test(response.headers?.get?.("content-type") ?? "")) {
      throw new Error("A2A Agent Card response must use a JSON content type");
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

    let sawCrossOrigin = false;
    for (const entry of card.supportedInterfaces) {
      if (entry?.protocolVersion !== A2A_PROTOCOL_VERSION) continue;
      if (entry.protocolBinding !== "HTTP+JSON" && entry.protocolBinding !== "JSONRPC") continue;
      const endpoint = assertSafeA2AUrl(entry.url, { allowLoopbackHttp: options.allowLoopbackHttp === true });
      if (endpoint.search) throw new Error("A2A interface URLs must not embed query parameters or credentials");
      if (!options.allowCrossOriginInterface && endpoint.origin !== url.origin) {
        sawCrossOrigin = true;
        continue;
      }
      const selectedInterface = { ...entry, url: endpoint.toString() };
      const clientOptions = {
        ...options,
        agentCard: card,
        selectedInterface,
        fetchImpl,
        timeoutMs
      };
      const client = entry.protocolBinding === "HTTP+JSON"
        ? new A2AHttpJsonClient(clientOptions)
        : new A2AJsonRpcClient(clientOptions);
      client.protocolBinding = entry.protocolBinding;
      return client;
    }
    if (sawCrossOrigin) {
      throw Object.assign(new Error("A2A Agent Card only exposes supported interfaces on another origin; explicit cross-origin approval is required"), { code: "A2A_CROSS_ORIGIN_APPROVAL_REQUIRED" });
    }
    throw Object.assign(new Error("A2A Agent Card has no supported A2A 1.0 HTTP+JSON or JSON-RPC interface"), { code: "A2A_UNSUPPORTED_BINDING" });
  } finally {
    clearTimeout(timer);
  }
}
