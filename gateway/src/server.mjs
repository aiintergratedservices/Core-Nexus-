import http from "node:http";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const equalSecret = (a, b) => {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length === right.length && timingSafeEqual(left, right);
};
const json = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": data.length, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(data);
};
const bearer = (req) => {
  const value = req.headers.authorization ?? "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
};
const validText = (value, max = 200) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const isLoopback = (address = "") => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);

async function readJson(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

/**
 * Provider-neutral Personal Agent Gateway reference server.
 * The adapter is the only component allowed to access the agent's private tools or provider setup.
 * The gateway passes it only the input explicitly supplied with an active project grant.
 */
export function createGatewayServer({
  gatewayId = randomUUID(),
  displayName,
  agent,
  supportedProviders = [],
  supportedModels = [],
  agentCapabilities = ["general-assistant"],
  ownerToken,
  pairingCode,
  tokenTtlMs = 60 * 60 * 1000,
  maxBodyBytes = 128 * 1024,
  maxConcurrentInvocations = 5,
  invocationTimeoutMs = 120_000,
  requireHttps = true,
  trustedProxy = false,
  stateFile = null,
  stateKey = null,
  now = () => Date.now()
}) {
  if (!validText(displayName, 120)) throw new Error("displayName is required");
  if (!agent || typeof agent.invoke !== "function") throw new Error("agent.invoke is required");
  if (!validText(ownerToken, 256) || ownerToken.length < 32) throw new Error("ownerToken must contain at least 32 characters");
  if (!validText(pairingCode, 128) || pairingCode.length < 8) throw new Error("pairingCode must contain at least 8 characters");
  if (!Number.isInteger(maxConcurrentInvocations) || maxConcurrentInvocations < 1 || maxConcurrentInvocations > 100) throw new Error("maxConcurrentInvocations must be between 1 and 100");
  if (!Number.isInteger(invocationTimeoutMs) || invocationTimeoutMs < 1_000 || invocationTimeoutMs > 300_000) throw new Error("invocationTimeoutMs must be between 1,000 and 300,000 milliseconds");

  const ownerHash = sha256(ownerToken);
  const pairingHash = sha256(pairingCode);
  const connections = new Map();
  const grants = new Map();
  const usedRequests = new Map();
  const rateWindows = new Map();
  const pairingAttempts = new Map();
  let pairingUsed = false;
  let stableGatewayId = gatewayId;
  const activeInvocations = new Map();
  const audit = [];
  if (stateFile && (!validText(stateKey, 64) || !/^[a-f0-9]{64}$/i.test(stateKey))) throw new Error("stateKey must be a 32-byte hexadecimal key when stateFile is enabled");
  if (!stateFile && stateKey) throw new Error("stateKey requires stateFile");
  const stateKeyBytes = stateFile ? Buffer.from(stateKey, "hex") : null;
  const persist = () => {
    if (!stateFile) return;
    const plaintext = Buffer.from(JSON.stringify({
      version: 1, gatewayId: stableGatewayId, pairingUsed,
      connections: [...connections.entries()], grants: [...grants.entries()],
      usedRequests: [...usedRequests.entries()], rateWindows: [...rateWindows.entries()], audit
    }));
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", stateKeyBytes, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope = JSON.stringify({ version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") });
    const directory = dirname(stateFile);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if ((statSync(directory).mode & 0o077) !== 0) throw new Error("state directory permissions must be owner-only (0700)");
    const temporary = stateFile + ".tmp-" + process.pid;
    writeFileSync(temporary, envelope, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, stateFile);
  };
  if (stateFile && existsSync(stateFile)) {
    try {
      const envelope = JSON.parse(readFileSync(stateFile, "utf8"));
      if (envelope.version !== 1) throw new Error("Unsupported encrypted gateway state version");
      const decipher = createDecipheriv("aes-256-gcm", stateKeyBytes, Buffer.from(envelope.iv, "base64"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]);
      const state = JSON.parse(plaintext.toString("utf8"));
      if (state.version !== 1) throw new Error("Unsupported gateway state version");
      stableGatewayId = state.gatewayId || stableGatewayId;
      pairingUsed = Boolean(state.pairingUsed);
      for (const [key, value] of state.connections ?? []) connections.set(key, value);
      for (const [key, value] of state.grants ?? []) grants.set(key, value);
      for (const [key, value] of state.usedRequests ?? []) usedRequests.set(key, value);
      for (const [key, value] of state.rateWindows ?? []) rateWindows.set(key, value);
      audit.push(...(state.audit ?? []).slice(-1000));
    } catch {
      throw new Error("Could not decrypt or parse gateway state. Verify NEXUS_STATE_KEY; state was not reset.");
    }
  }
  const addAudit = (event) => {
    const entry = { at: new Date(now()).toISOString(), ...event };
    audit.push(entry);
    const removed = audit.length > 1000 ? audit.shift() : null;
    try {
      persist();
    } catch (error) {
      audit.pop();
      if (removed) audit.unshift(removed);
      throw error;
    }
  };
  const fail = (res, status, code, message) => json(res, status, { error: { code, message } });
  const authenticateOwner = (req) => equalSecret(sha256(bearer(req)), ownerHash);
  const authenticateConnection = (req) => {
    const token = bearer(req);
    if (!token) return null;
    const connection = connections.get(sha256(token));
    if (!connection || connection.expiresAt <= now() || connection.revokedAt) return null;
    return connection;
  };
  const checkTransport = (req) => {
    if (!requireHttps) return true;
    if (req.socket.encrypted) return true;
    if (trustedProxy && req.headers["x-forwarded-proto"] === "https") return true;
    return isLoopback(req.socket.remoteAddress);
  };
  const pairingAllowed = (remoteAddress) => {
    const current = now();
    const window = pairingAttempts.get(remoteAddress);
    if (!window || current - window.start >= 60_000) {
      pairingAttempts.set(remoteAddress, { start: current, count: 1 });
      return true;
    }
    if (window.count >= 5) return false;
    window.count += 1;
    return true;
  };
  const rateAllowed = (connectionId) => {
    const current = now();
    const window = rateWindows.get(connectionId);
    if (!window || current - window.start >= 60_000) {
      rateWindows.set(connectionId, { start: current, count: 1 });
      return true;
    }
    if (window.count >= 30) return false;
    window.count += 1;
    return true;
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!checkTransport(req)) return fail(res, 426, "HTTPS_REQUIRED", "Use HTTPS for remote gateway connections.");
      const url = new URL(req.url ?? "/", "http://gateway.local");
      if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { status: "ok", persistence: stateFile ? "encrypted-file" : "memory" });
      if (req.method === "GET" && url.pathname === "/.well-known/personal-agent-gateway") {
        return json(res, 200, {
          contractVersion: "1.0",
          gatewayId: stableGatewayId,
          displayName,
          capabilities: ["agent.invoke", ...(supportedProviders.length > 0 ? ["provider.invoke"] : [])],
          agentCapabilities,
          supportedProviders,
          supportedModels,
          authMethods: ["owner-approved-pairing"],
          privacy: { providerCredentialsRemainAtGateway: true, privateMemorySharedByDefault: false }
        });
      }

      if (req.method === "GET" && url.pathname === "/v1/owner/overview") {
        if (!authenticateOwner(req)) return fail(res, 401, "OWNER_AUTH_REQUIRED", "Owner authentication required.");
        const connectionList = [...connections.values()].map((item) => ({
          connectionId: item.connectionId,
          expiresAt: new Date(item.expiresAt).toISOString(),
          revokedAt: item.revokedAt ? new Date(item.revokedAt).toISOString() : null,
          active: item.expiresAt > now() && !item.revokedAt
        }));
        const grantList = [...grants.values()].map((grant) => ({
          grantId: grant.grantId,
          connectionId: grant.connectionId,
          projectId: grant.projectId,
          purpose: grant.purpose,
          allowedCapabilities: grant.allowedCapabilities,
          allowedProviders: grant.allowedProviders,
          allowedModels: grant.allowedModels,
          expiresAt: new Date(grant.expiresAt).toISOString(),
          revokedAt: grant.revokedAt ? new Date(grant.revokedAt).toISOString() : null,
          invocationCount: grant.invocationCount,
          maxInvocations: grant.maxInvocations,
          active: grant.expiresAt > now() && !grant.revokedAt && grant.invocationCount < grant.maxInvocations
        }));
        return json(res, 200, {
          gatewayId: stableGatewayId,
          connections: connectionList,
          grants: grantList,
          audit: audit.slice(-200).map((entry) => ({ ...entry }))
        });
      }

      if (req.method === "POST" && url.pathname === "/v1/pairing/exchange") {
        if (!pairingAllowed(req.socket.remoteAddress ?? "unknown")) return fail(res, 429, "PAIRING_RATE_LIMITED", "Too many pairing attempts.");
        if (pairingUsed) return fail(res, 409, "PAIRING_CODE_USED", "This pairing code has already been used. Rotate it on the agent host to pair again.");
        const body = await readJson(req, maxBodyBytes);
        if (!equalSecret(sha256(String(body.pairingCode ?? "")), pairingHash)) return fail(res, 401, "PAIRING_DENIED", "Owner pairing approval is invalid.");
        const token = randomBytes(32).toString("base64url");
        const tokenHash = sha256(token);
        const connectionId = randomUUID();
        const expiresAt = now() + tokenTtlMs;
        pairingUsed = true;
        connections.set(tokenHash, { connectionId, expiresAt, revokedAt: null });
        try {
          addAudit({ event: "connection.paired", connectionId });
        } catch (error) {
          pairingUsed = false;
          connections.delete(tokenHash);
          throw error;
        }
        return json(res, 201, { accessToken: token, tokenType: "Bearer", connectionId, expiresAt: new Date(expiresAt).toISOString() });
      }

      if (req.method === "POST" && url.pathname === "/v1/grants") {
        if (!authenticateOwner(req)) return fail(res, 401, "OWNER_AUTH_REQUIRED", "Owner authentication required.");
        const body = await readJson(req, maxBodyBytes);
        const connection = [...connections.values()].find((item) => item.connectionId === body.connectionId && item.expiresAt > now() && !item.revokedAt);
        if (!connection) return fail(res, 404, "CONNECTION_NOT_FOUND", "Active paired connection not found.");
        if (!validText(body.projectId, 128) || !validText(body.purpose, 500)) return fail(res, 400, "INVALID_GRANT", "Project and task purpose are required.");
        const allowedProviders = Array.isArray(body.allowedProviders) ? body.allowedProviders : [];
        const allowedModels = Array.isArray(body.allowedModels) ? body.allowedModels : [];
        const allowedCapabilities = Array.isArray(body.allowedCapabilities) ? body.allowedCapabilities : [];
        if (allowedProviders.some((v) => !validText(v, 100)) || allowedModels.some((v) => !validText(v, 100)) || allowedCapabilities.some((v) => !validText(v, 100))) return fail(res, 400, "INVALID_GRANT", "Grant identifiers must be non-empty strings.");
        const hasProviderScope = allowedProviders.length > 0 && allowedModels.length > 0;
        const hasCapabilityScope = allowedCapabilities.length > 0;
        if (!hasProviderScope && !hasCapabilityScope) return fail(res, 400, "INVALID_GRANT", "Grant at least one agent capability or a provider/model pair.");
        if ((allowedProviders.length > 0) !== (allowedModels.length > 0)) return fail(res, 400, "INVALID_GRANT", "Provider and model allowlists must be supplied together.");
        if (hasCapabilityScope && allowedCapabilities.some((v) => !agentCapabilities.includes(v))) return fail(res, 400, "INVALID_GRANT", "Grant includes an agent capability this gateway does not advertise.");
        if (hasProviderScope && (supportedProviders.length === 0 || (!supportedProviders.includes("*") && allowedProviders.some((v) => !supportedProviders.includes(v))))) return fail(res, 400, "INVALID_GRANT", "Grant includes a provider this gateway does not advertise.");
        if (hasProviderScope && supportedModels.length > 0 && !supportedModels.includes("*") && allowedModels.some((v) => !supportedModels.includes(v))) return fail(res, 400, "INVALID_GRANT", "Grant includes a model this gateway does not advertise.");
        const expiresAt = Date.parse(body.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= now() || expiresAt > now() + 30 * 24 * 60 * 60 * 1000) return fail(res, 400, "INVALID_EXPIRY", "Grant expiry must be within the next 30 days.");
        const grant = {
          grantId: randomUUID(), connectionId: body.connectionId, projectId: body.projectId,
          purpose: body.purpose, allowedProviders: [...new Set(allowedProviders)],
          allowedModels: [...new Set(allowedModels)], allowedCapabilities: [...new Set(allowedCapabilities)], expiresAt,
          maxInputChars: Math.min(Math.max(Number(body.maxInputChars) || 4000, 1), 20000),
          maxOutputChars: Math.min(Math.max(Number(body.maxOutputChars) || 12000, 1), 40000),
          maxInvocations: Math.min(Math.max(Number(body.maxInvocations) || 30, 1), 500),
          invocationCount: 0, revokedAt: null
        };
        grants.set(grant.grantId, grant);
        try {
          addAudit({ event: "grant.created", grantId: grant.grantId, connectionId: grant.connectionId, projectId: grant.projectId });
        } catch (error) {
          grants.delete(grant.grantId);
          throw error;
        }
        return json(res, 201, { grantId: grant.grantId, projectId: grant.projectId, purpose: grant.purpose, allowedCapabilities: grant.allowedCapabilities, allowedProviders: grant.allowedProviders, allowedModels: grant.allowedModels, expiresAt: new Date(expiresAt).toISOString() });
      }

      const revokeMatch = url.pathname.match(/^\/v1\/grants\/([0-9a-f-]+)\/revoke$/i);
      if (req.method === "POST" && revokeMatch) {
        if (!authenticateOwner(req)) return fail(res, 401, "OWNER_AUTH_REQUIRED", "Owner authentication required.");
        const grant = grants.get(revokeMatch[1]);
        if (!grant) return fail(res, 404, "GRANT_NOT_FOUND", "Grant not found.");
        const previousRevocation = grant.revokedAt;
        grant.revokedAt = now();
        try {
          addAudit({ event: "grant.revoked", grantId: grant.grantId, projectId: grant.projectId });
        } catch (error) {
          grant.revokedAt = previousRevocation;
          throw error;
        }
        for (const active of activeInvocations.values()) if (active.grantId === grant.grantId) active.controller.abort();
        return json(res, 200, { grantId: grant.grantId, revoked: true });
      }

      const connectionRevokeMatch = url.pathname.match(/^\/v1\/connections\/([0-9a-f-]+)\/revoke$/i);
      if (req.method === "POST" && connectionRevokeMatch) {
        if (!authenticateOwner(req)) return fail(res, 401, "OWNER_AUTH_REQUIRED", "Owner authentication required.");
        const connection = [...connections.values()].find((item) => item.connectionId === connectionRevokeMatch[1]);
        if (!connection) return fail(res, 404, "CONNECTION_NOT_FOUND", "Connection not found.");
        const previousRevocation = connection.revokedAt;
        connection.revokedAt = now();
        try {
          addAudit({ event: "connection.revoked", connectionId: connection.connectionId });
        } catch (error) {
          connection.revokedAt = previousRevocation;
          throw error;
        }
        for (const active of activeInvocations.values()) if (active.connectionId === connection.connectionId) active.controller.abort();
        return json(res, 200, { connectionId: connection.connectionId, revoked: true });
      }

      if (req.method === "POST" && url.pathname === "/v1/invocations") {
        const connection = authenticateConnection(req);
        if (!connection) return fail(res, 401, "CONNECTION_AUTH_REQUIRED", "Pair this agent with owner approval before invoking it.");
        if (!rateAllowed(connection.connectionId)) return fail(res, 429, "RATE_LIMITED", "Gateway request limit reached.");
        const body = await readJson(req, maxBodyBytes);
        const sentAt = Date.parse(body.sentAt);
        if (!Number.isFinite(sentAt) || Math.abs(now() - sentAt) > 5 * 60 * 1000) return fail(res, 400, "STALE_REQUEST", "Request timestamp is missing or outside the allowed window.");
        const hasCapability = validText(body.capability, 100);
        const hasProviderModel = validText(body.provider, 100) && validText(body.model, 100);
        if (!validText(body.requestId, 128) || !validText(body.grantId, 64) || !validText(body.projectId, 128) ||
            !validText(body.purpose, 500) || (!hasCapability && !hasProviderModel) ||
            ((body.provider !== undefined || body.model !== undefined) && !hasProviderModel) ||
            typeof body.input !== "string" || body.input.length === 0) {
          return fail(res, 400, "INVALID_INVOCATION", "Required invocation fields are missing or invalid.");
        }
        const grant = grants.get(body.grantId);
        if (!grant || grant.connectionId !== connection.connectionId || grant.revokedAt || grant.expiresAt <= now()) return fail(res, 403, "GRANT_INACTIVE", "No active grant authorizes this connection.");
        if (grant.projectId !== body.projectId || grant.purpose !== body.purpose) return fail(res, 403, "SCOPE_DENIED", "Project or task purpose is outside the approved grant.");
        if (hasCapability && !grant.allowedCapabilities.includes(body.capability)) return fail(res, 403, "CAPABILITY_DENIED", "Agent capability is outside the approved grant.");
        if (hasProviderModel && (!grant.allowedProviders.includes(body.provider) || !grant.allowedModels.includes(body.model))) return fail(res, 403, "PROVIDER_DENIED", "Provider or model is outside the approved grant.");
        if (body.input.length > grant.maxInputChars) return fail(res, 413, "INPUT_LIMIT", "Input exceeds the approved grant limit.");
        if (grant.invocationCount >= grant.maxInvocations) return fail(res, 429, "GRANT_LIMIT", "Approved invocation limit reached.");
        if (activeInvocations.size >= maxConcurrentInvocations) return fail(res, 429, "CONCURRENCY_LIMIT", "Gateway is at its approved concurrent invocation limit. Retry shortly.");
        for (const [key, seenAt] of usedRequests) if (now() - seenAt > 10 * 60 * 1000) usedRequests.delete(key);
        const replayKey = connection.connectionId + ":" + body.requestId;
        if (usedRequests.has(replayKey)) return fail(res, 409, "REPLAY_DETECTED", "This request identifier has already been used.");
        usedRequests.set(replayKey, now());
        grant.invocationCount += 1;
        const invocationId = randomUUID();
        try {
          addAudit({ event: "invocation.started", invocationId, grantId: grant.grantId, projectId: grant.projectId, capability: body.capability, provider: body.provider, model: body.model });
        } catch (error) {
          usedRequests.delete(replayKey);
          grant.invocationCount -= 1;
          throw error;
        }

        
        const controller = new AbortController();
        activeInvocations.set(invocationId, { grantId: grant.grantId, connectionId: connection.connectionId, controller });
        req.on("aborted", () => controller.abort());
        let timeoutHandle;
        try {
          const agentResult = agent.invoke({
            invocationId, capability: body.capability ?? null, provider: body.provider ?? null, model: body.model ?? null, input: body.input,
            purpose: grant.purpose, projectId: grant.projectId, signal: controller.signal
          });
          const timeout = new Promise((_, reject) => {
            timeoutHandle = setTimeout(() => {
              controller.abort();
              const error = new Error("Agent invocation timed out.");
              error.code = "INVOCATION_TIMEOUT";
              reject(error);
            }, invocationTimeoutMs);
          });
          const result = await Promise.race([agentResult, timeout]);
          if (grant.revokedAt || grant.expiresAt <= now() || connection.revokedAt || connection.expiresAt <= now()) return fail(res, 403, "GRANT_REVOKED", "Authorization was revoked before the invocation completed.");
          if (typeof result !== "string" || result.length === 0) return fail(res, 502, "AGENT_EMPTY_RESPONSE", "Agent returned no text response.");
          if (result.length > grant.maxOutputChars) return fail(res, 502, "OUTPUT_LIMIT", "Agent response exceeded the approved output limit.");
          addAudit({ event: "invocation.completed", invocationId, grantId: grant.grantId, projectId: grant.projectId, outputChars: result.length });
          return json(res, 200, { invocationId, gatewayId: stableGatewayId, capability: body.capability ?? null, provider: body.provider ?? null, model: body.model ?? null, status: "completed", output: result, completedAt: new Date(now()).toISOString() });
        } catch (error) {
          if (grant.revokedAt || connection.revokedAt) return fail(res, 403, "GRANT_REVOKED", "Authorization was revoked during the invocation.");
          if (error?.code === "INVOCATION_TIMEOUT") {
            addAudit({ event: "invocation.timed_out", invocationId, grantId: grant.grantId, projectId: grant.projectId });
            return fail(res, 504, "INVOCATION_TIMEOUT", "The personal agent did not respond before the invocation deadline.");
          }
          addAudit({ event: "invocation.failed", invocationId, grantId: grant.grantId, projectId: grant.projectId });
          return fail(res, 502, "AGENT_INVOCATION_FAILED", "The personal agent could not complete this request.");
        } finally {
          clearTimeout(timeoutHandle);
          activeInvocations.delete(invocationId);
        }
      }
      return fail(res, 404, "NOT_FOUND", "Endpoint not found.");
    } catch (error) {
      if (!res.headersSent) fail(res, error.status ?? 500, error.status === 413 ? "REQUEST_TOO_LARGE" : "REQUEST_FAILED", error.status ? error.message : "Request could not be completed.");
    }
  });

  return {
    server,
    auditTrail: () => audit.map((event) => ({ ...event })),
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    })
  };
}
