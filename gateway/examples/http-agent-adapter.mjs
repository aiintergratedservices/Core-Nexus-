/**
 * Generic bridge for an existing personal agent that exposes a small HTTP task endpoint.
 *
 * Configure NEXUS_AGENT_HTTP_ENDPOINT and optionally NEXUS_AGENT_HTTP_TOKEN.
 * The endpoint must accept the JSON contract below and return { "output": "..." }.
 * Map this request/response in a thin local shim if the existing agent uses another schema.
 */
const endpointValue = process.env.NEXUS_AGENT_HTTP_ENDPOINT;
const authToken = process.env.NEXUS_AGENT_HTTP_TOKEN;
const timeoutMs = Math.min(Math.max(Number(process.env.NEXUS_AGENT_HTTP_TIMEOUT_MS) || 45_000, 1_000), 120_000);
const maxResponseBytes = 256 * 1024;

function validatedEndpoint(value) {
  if (!value) throw new Error("NEXUS_AGENT_HTTP_ENDPOINT is required");
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Agent HTTP endpoint must use HTTPS, except for loopback development");
  }
  if (url.username || url.password || url.hash || url.search) throw new Error("Agent endpoint URL must not contain credentials, query parameters, or a fragment");
  return url;
}

const endpoint = validatedEndpoint(endpointValue);

export async function invoke({ invocationId, capability, provider, model, input, purpose, projectId, signal }) {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Agent endpoint request timed out")), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        "accept": "application/json",
        ...(authToken ? { authorization: "Bearer " + authToken } : {})
      },
      body: JSON.stringify({
        requestId: invocationId,
        capability: capability ?? null,
        provider: provider ?? null,
        model: model ?? null,
        prompt: input,
        purpose,
        projectId
      })
    });
    if (!response.ok) throw new Error("Agent endpoint returned HTTP " + response.status);
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > maxResponseBytes) throw new Error("Agent endpoint response exceeded the size limit");
    const chunks = [];
    let receivedBytes = 0;
    for await (const chunk of response.body ?? []) {
      receivedBytes += chunk.length;
      if (receivedBytes > maxResponseBytes) throw new Error("Agent endpoint response exceeded the size limit");
      chunks.push(Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    let result;
    try { result = JSON.parse(raw); } catch { throw new Error("Agent endpoint returned invalid JSON"); }
    if (typeof result.output !== "string" || !result.output.trim()) throw new Error("Agent endpoint response must contain a non-empty output string");
    return result.output;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}
