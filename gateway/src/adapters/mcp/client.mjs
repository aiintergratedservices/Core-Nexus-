import { isIP } from "node:net";

const MCP_SPEC_VERSION = "2026-07-28";
const MAX_ENDPOINT_LENGTH = 2048;
const DEFAULT_INPUT_BYTES = 32 * 1024;
const DEFAULT_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_MAX_OPERATIONS = 50;

function assertSafeEndpoint(value, { allowLoopbackHttp = false } = {}) {
  if (typeof value !== "string" || value.length > MAX_ENDPOINT_LENGTH) throw new TypeError("A bounded MCP endpoint URL is required");
  let url;
  try { url = new URL(value); } catch { throw new TypeError("MCP endpoint must be an absolute URL"); }
  if (url.username || url.password || url.search || url.hash) throw new Error("MCP endpoint must not contain credentials, query parameters, or fragments");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const loopback = host === "localhost" || host === "::1" || host === "127.0.0.1";
  const loopbackDev = allowLoopbackHttp && loopback && url.protocol === "http:";
  if (loopback && !loopbackDev) throw new Error("Loopback MCP endpoints are allowed only with explicit HTTP development mode");
  if (url.protocol !== "https:" && !loopbackDev) {
    throw new Error("Remote MCP endpoints require HTTPS; HTTP is permitted only for explicitly enabled loopback development");
  }
  if (host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal")) {
    if (!loopbackDev) throw new Error("Local hostnames are not allowed for remote MCP endpoints");
  }
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    const privateAddress = a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    if (privateAddress && !loopbackDev) throw new Error("Private IP literals are not allowed for remote MCP endpoints");
  }
  if (family === 6 && (host === "::" || host === "::1" || host.startsWith("::ffff:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb"))) {
    if (!loopbackDev) throw new Error("Private IPv6 literals are not allowed for remote MCP endpoints");
  }
  return url;
}

function validateNameList(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 512)) {
    throw new TypeError(`${label} must be an array of bounded non-empty strings`);
  }
  if (new Set(value).size !== value.length) throw new TypeError(`${label} must not contain duplicates`);
  return [...value];
}

function jsonByteLength(value, label) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw new TypeError(`${label} must be JSON serializable`); }
  if (encoded === undefined) throw new TypeError(`${label} must be JSON serializable`);
  return Buffer.byteLength(encoded, "utf8");
}

function validateGrant(grant, assertGrantActive) {
  if (!grant || typeof grant !== "object" || grant.ownerApproved !== true) throw new Error("An explicit owner-approved MCP grant is required");
  for (const field of ["id", "projectId", "purpose", "expiresAt"]) {
    if (typeof grant[field] !== "string" || !grant[field].trim()) throw new TypeError(`MCP grant ${field} is required`);
  }
  if (!Number.isFinite(Date.parse(grant.expiresAt))) throw new TypeError("MCP grant expiresAt must be an ISO date-time");
  if (typeof assertGrantActive !== "function") throw new TypeError("A live grant/revocation verifier is required");
  const allowedTools = validateNameList(grant.allowedTools ?? [], "allowedTools");
  const allowedResources = validateNameList(grant.allowedResources ?? [], "allowedResources");
  const allowedPrompts = validateNameList(grant.allowedPrompts ?? [], "allowedPrompts");
  const maxOperations = grant.maxOperations ?? DEFAULT_MAX_OPERATIONS;
  const maxInputBytes = grant.maxInputBytes ?? DEFAULT_INPUT_BYTES;
  const maxOutputBytes = grant.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES;
  const timeoutMs = grant.timeoutMs ?? 60_000;
  for (const flag of ["allowToolDiscovery", "allowResourceDiscovery", "allowPromptDiscovery"]) {
    if (grant[flag] !== undefined && typeof grant[flag] !== "boolean") throw new TypeError(`MCP grant ${flag} must be boolean`);
  }
  for (const [name, value, min, max] of [
    ["maxOperations", maxOperations, 1, 10_000],
    ["maxInputBytes", maxInputBytes, 256, 1024 * 1024],
    ["maxOutputBytes", maxOutputBytes, 1024, 5 * 1024 * 1024],
    ["timeoutMs", timeoutMs, 100, 600_000]
  ]) if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be between ${min} and ${max}`);
  return {
    ...grant,
    allowedTools,
    allowedResources,
    allowedPrompts,
    maxOperations,
    maxInputBytes,
    maxOutputBytes,
    timeoutMs
  };
}

/**
 * Scoped MCP Streamable HTTP connector. Uses the official MCP TypeScript SDK
 * (v2) and negotiates modern 2026-07-28 or a compatible legacy server.
 *
 * This class does not run arbitrary local processes. Local stdio requires a
 * separately reviewed owner-installed/sandboxed connector.
 */
export class McpAdapterClient {
  #client;
  #transport;
  #grant;
  #assertGrantActive;
  #operations = 0;
  #lock = Promise.resolve();
  #closed = false;

  constructor({ client, transport, grant, assertGrantActive }) {
    this.#client = client;
    this.#transport = transport;
    this.#grant = validateGrant(grant, assertGrantActive);
    this.#assertGrantActive = assertGrantActive;
  }

  static async connect({
    endpoint,
    grant,
    assertGrantActive,
    tokenProvider,
    oauthClientProvider,
    fetchImpl,
    allowLoopbackHttp = false,
    versionMode = "auto",
    sdk
  }) {
    const url = assertSafeEndpoint(endpoint, { allowLoopbackHttp });
    const normalizedGrant = validateGrant(grant, assertGrantActive);
    if (Date.now() >= Date.parse(normalizedGrant.expiresAt)) throw new Error("MCP grant has expired");
    const initiallyActive = await assertGrantActive({ grantId: normalizedGrant.id, projectId: normalizedGrant.projectId, purpose: normalizedGrant.purpose, operation: "connection.open", resource: null });
    if (initiallyActive !== true) throw new Error("MCP grant is revoked, expired, or no longer authorized");
    if (!["auto", "legacy", "modern"].includes(versionMode)) throw new TypeError("versionMode must be auto, legacy, or modern");
    const implementation = sdk ?? await import("@modelcontextprotocol/client");
    if (typeof implementation.Client !== "function" || typeof implementation.StreamableHTTPClientTransport !== "function") {
      throw new Error("The official @modelcontextprotocol/client SDK v2 is required");
    }
    const versionNegotiation = versionMode === "modern"
      ? { mode: { pin: MCP_SPEC_VERSION } }
      : { mode: versionMode === "legacy" ? "legacy" : "auto" };
    const client = new implementation.Client(
      { name: "core-nexus-mcp-bridge", version: "0.1.0" },
      { versionNegotiation, listMaxPages: 32 }
    );
    if (oauthClientProvider && tokenProvider) throw new TypeError("Supply either an OAuth client provider or a bearer token provider, not both");
    const authProvider = oauthClientProvider ?? (typeof tokenProvider === "function" ? {
      token: async () => {
        const token = await tokenProvider();
        if (typeof token !== "string" || !token.trim() || token.length > 8192 || /[\r\n]/.test(token)) throw new Error("MCP bearer token provider returned an invalid token");
        return token;
      }
    } : undefined);
    const transportOptions = {
      authProvider,
      redirectPolicy: "same-origin",
      requestInit: { redirect: "error" },
      ...(typeof fetchImpl === "function" ? { fetch: fetchImpl } : {})
    };
    const transport = new implementation.StreamableHTTPClientTransport(url, transportOptions);
    try {
      await client.connect(transport);
      const era = typeof client.getProtocolEra === "function" ? client.getProtocolEra() : undefined;
      if (versionMode === "modern" && era !== "modern") throw new Error("MCP server did not negotiate the pinned 2026-07-28 protocol");
      return new McpAdapterClient({ client, transport, grant: normalizedGrant, assertGrantActive });
    } catch (error) {
      await transport.close?.().catch?.(() => {});
      throw error;
    }
  }

  getProfile() {
    const profile = {
      protocol: "mcp",
      protocolEra: this.#client.getProtocolEra?.() ?? "unknown",
      protocolVersion: this.#transport.protocolVersion ?? undefined,
      server: this.#client.getServerVersion?.() ?? undefined,
      capabilities: this.#client.getServerCapabilities?.() ?? {},
      instructions: this.#client.getInstructions?.() ?? undefined,
      specBaseline: MCP_SPEC_VERSION
    };
    if (jsonByteLength(profile, "MCP connection profile") > this.#grant.maxOutputBytes) throw new Error("MCP connection profile exceeds the owner-approved output limit");
    return profile;
  }

  async #authorize(operation, resource) {
    const previous = this.#lock;
    let release;
    this.#lock = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      if (this.#closed) throw new Error("MCP connection is closed");
      if (Date.now() >= Date.parse(this.#grant.expiresAt)) throw new Error("MCP grant has expired");
      if (this.#operations >= this.#grant.maxOperations) throw new Error("MCP grant operation budget is exhausted");
      this.#operations += 1;
      const active = await this.#assertGrantActive({
        grantId: this.#grant.id,
        projectId: this.#grant.projectId,
        purpose: this.#grant.purpose,
        operation,
        resource
      });
      if (active !== true) throw new Error("MCP grant is revoked, expired, or no longer authorized");
    } finally {
      release();
    }
  }

  #assertOutputBound(result) {
    if (jsonByteLength(result, "MCP result") > this.#grant.maxOutputBytes) {
      throw new Error("MCP result exceeds the owner-approved output limit");
    }
    return result;
  }

  async listTools() {
    if (this.#grant.allowToolDiscovery !== true) throw new Error("MCP tool discovery was not owner-approved");
    await this.#authorize("tools.list", null);
    const result = await this.#client.listTools();
    return this.#assertOutputBound({
      ...result,
      tools: (result.tools ?? []).filter((tool) => this.#grant.allowedTools.includes(tool.name))
    });
  }

  async callTool(name, args = {}, { onProgress } = {}) {
    if (typeof name !== "string" || !this.#grant.allowedTools.includes(name)) throw new Error("MCP tool is not included in the owner-approved grant");
    if (jsonByteLength(args, "MCP tool arguments") > this.#grant.maxInputBytes) throw new Error("MCP tool arguments exceed the owner-approved input limit");
    await this.#authorize("tools.call", name);
    const result = await this.#client.callTool(
      { name, arguments: args },
      { onprogress: onProgress, resetTimeoutOnProgress: true, maxTotalTimeout: this.#grant.timeoutMs }
    );
    return this.#assertOutputBound(result);
  }

  async listResources() {
    if (this.#grant.allowResourceDiscovery !== true) throw new Error("MCP resource discovery was not owner-approved");
    await this.#authorize("resources.list", null);
    const result = await this.#client.listResources();
    return this.#assertOutputBound({
      ...result,
      resources: (result.resources ?? []).filter((resource) => this.#grant.allowedResources.includes(resource.uri))
    });
  }

  async readResource(uri) {
    if (typeof uri !== "string" || !this.#grant.allowedResources.includes(uri)) throw new Error("MCP resource URI is not included in the owner-approved grant");
    await this.#authorize("resources.read", uri);
    return this.#assertOutputBound(await this.#client.readResource({ uri }));
  }

  async listPrompts() {
    if (this.#grant.allowPromptDiscovery !== true) throw new Error("MCP prompt discovery was not owner-approved");
    await this.#authorize("prompts.list", null);
    const result = await this.#client.listPrompts();
    return this.#assertOutputBound({
      ...result,
      prompts: (result.prompts ?? []).filter((prompt) => this.#grant.allowedPrompts.includes(prompt.name))
    });
  }

  async getPrompt(name, args = {}) {
    if (typeof name !== "string" || !this.#grant.allowedPrompts.includes(name)) throw new Error("MCP prompt is not included in the owner-approved grant");
    if (jsonByteLength(args, "MCP prompt arguments") > this.#grant.maxInputBytes) throw new Error("MCP prompt arguments exceed the owner-approved input limit");
    await this.#authorize("prompts.get", name);
    return this.#assertOutputBound(await this.#client.getPrompt({ name, arguments: args }));
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    await this.#client.close();
  }
}

export const MCP_SPEC_BASELINE = MCP_SPEC_VERSION;
export const MCP_SDK_REQUIRED_VERSION = "2.5.0";
