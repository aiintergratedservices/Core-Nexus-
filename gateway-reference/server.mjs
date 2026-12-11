import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";

const json = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(payload) });
  res.end(payload);
};
const digest = value => createHash("sha256").update(value).digest("hex");
async function readJson(req, maxBytes) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Invalid JSON"), { status: 400 }); }
}

/**
 * Reference implementation of the assistant-owned side of Gateway Contract v1.
 * Provider credentials remain inside providerInvoker's closure and are never
 * accepted from, returned to, or logged by this HTTP layer.
 *
 * Dependencies are deliberately injected: production deployments must provide
 * durable token/grant/replay stores and a provider adapter backed by the
 * assistant's existing secret vault.
 */
export function createGatewayServer({
  gatewayId, displayName, ownerSubject, providers, models = {},
  resolveAccessToken, loadGrant, isRevoked, providerInvoker, audit = async () => {},
  now = () => Date.now(), maxBodyBytes = 64 * 1024, maxInputChars = 24_000,
  maxDurationMs = 90_000, replayWindowMs = 60_000, rateLimit = 30
}) {
  for (const [name, fn] of Object.entries({ resolveAccessToken, loadGrant, isRevoked, providerInvoker })) {
    if (typeof fn !== "function") throw new TypeError(name + " must be a function");
  }
  const replay = new Map();
  const buckets = new Map();
  const capabilities = ["provider.invoke"];

  const server = createServer(async (req, res) => {
    const requestId = randomUUID();
    try {
      const url = new URL(req.url ?? "/", "https://gateway.invalid");
      if (req.method === "GET" && url.pathname === "/.well-known/personal-agent-gateway") {
        return json(res, 200, { contract_version: "1.0", gateway_id: gatewayId, display_name: displayName, owner_subject: ownerSubject, capabilities, providers, models, limits: { max_input_chars: maxInputChars, max_duration_ms: maxDurationMs }, auth_methods: ["bearer"], privacy_policy_uri: null });
      }
      if (req.method !== "POST" || url.pathname !== "/v1/invocations") {
        return json(res, 404, { error: "not_found", request_id: requestId });
      }

      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Bearer ") || auth.length > 4096) return json(res, 401, { error: "unauthorized", request_id: requestId });
      const token = auth.slice(7);
      const principal = await resolveAccessToken(token);
      if (!principal || principal.owner_subject !== ownerSubject || principal.audience !== gatewayId || principal.expires_at <= now()) {
        return json(res, 401, { error: "unauthorized", request_id: requestId });
      }

      const clientId = String(principal.subject ?? "unknown");
      const bucket = buckets.get(clientId) ?? { start: now(), count: 0 };
      if (now() - bucket.start >= 60_000) { bucket.start = now(); bucket.count = 0; }
      bucket.count += 1; buckets.set(clientId, bucket);
      if (bucket.count > rateLimit) return json(res, 429, { error: "rate_limited", request_id: requestId });

      const body = await readJson(req, maxBodyBytes);
      const { request_id, provider, model, input, purpose, project_id, delegation_grant, nonce, timestamp } = body ?? {};
      if (typeof request_id !== "string" || request_id.length < 8 || request_id.length > 128 ||
          typeof nonce !== "string" || nonce.length < 16 || nonce.length > 128 ||
          !Number.isFinite(timestamp) || Math.abs(now() - timestamp) > replayWindowMs) {
        return json(res, 400, { error: "invalid_request", request_id: requestId });
      }
      const replayKey = clientId + ":" + digest(nonce);
      for (const [key, expiry] of replay) if (expiry <= now()) replay.delete(key);
      if (replay.has(replayKey)) return json(res, 409, { error: "replay_detected", request_id: requestId });
      replay.set(replayKey, now() + replayWindowMs);

      if (typeof input !== "string" || input.length === 0 || input.length > maxInputChars ||
          typeof provider !== "string" || typeof model !== "string" ||
          typeof purpose !== "string" || purpose.length > 256) {
        return json(res, 400, { error: "invalid_request", request_id: requestId });
      }
      if (!providers.includes(provider) || (models[provider] && !models[provider].includes(model))) {
        return json(res, 403, { error: "provider_not_allowed", request_id: requestId });
      }
      if (typeof delegation_grant !== "string" || delegation_grant.length > 256) {
        return json(res, 403, { error: "grant_required", request_id: requestId });
      }

      const grant = await loadGrant(delegation_grant);
      const grantValid = grant &&
        grant.owner_subject === ownerSubject &&
        grant.subject === principal.subject &&
        grant.audience === gatewayId &&
        grant.expires_at > now() &&
        grant.project_id === (project_id ?? null) &&
        grant.purposes?.includes(purpose) &&
        grant.providers?.includes(provider) &&
        (!grant.models || grant.models.includes(model)) &&
        grant.max_input_chars >= input.length &&
        !(await isRevoked(grant.id));
      if (!grantValid) {
        await audit({ event: "invocation.denied", request_id, subject: clientId, provider, project_id: project_id ?? null, reason: "grant_invalid_or_out_of_scope" });
        return json(res, 403, { error: "scope_denied", request_id: requestId });
      }

      const controller = new AbortController();
      let timeout;
      const timeoutMs = Math.min(maxDurationMs, grant.max_duration_ms ?? maxDurationMs);
      const timeoutPromise = new Promise((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error("Invocation timed out"), { status: 504 }));
        }, timeoutMs);
      });
      try {
        const result = await Promise.race([
          providerInvoker({ provider, model, input, purpose, projectId: project_id ?? null, signal: controller.signal, limits: { maxOutputTokens: grant.max_output_tokens ?? 2048 } }),
          timeoutPromise
        ]);
        await audit({ event: "invocation.completed", request_id, subject: clientId, grant_id: grant.id, provider, model, project_id: project_id ?? null, status: "completed" });
        return json(res, 200, { request_id, invocation_id: randomUUID(), gateway_id: gatewayId, provider, model, status: "completed", output: String(result.output ?? ""), usage: result.usage ?? null, completed_at: new Date(now()).toISOString() });
      } finally { clearTimeout(timeout); }
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      // Never return provider exception messages: they may contain sensitive details.
      return json(res, status, { error: status === 500 ? "provider_failure" : "bad_request", request_id: requestId });
    }
  });
  return server;
}

export function sha256TokenFingerprint(token) { return digest(token); }
