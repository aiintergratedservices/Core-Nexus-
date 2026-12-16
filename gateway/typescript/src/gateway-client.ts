/**
 * TypeScript/JavaScript client for the Core Nexus Personal Agent Gateway
 * (Open Contract v1.0, `docs/GATEWAY-CONTRACT.md`).
 *
 * This is a direct mirror of the Python SDK (`gateway/python/`): same
 * methods, same validation bounds, same fail-closed security posture.
 * Dependency-free — it uses only the global `fetch`.
 *
 * Credentials remain in memory only. The embedding application owns secure
 * storage, consent, and human approval for consequential actions. Never
 * hardcode, commit, or log tokens or pairing codes.
 */
import { randomUUID } from "node:crypto";
import { GatewayError } from "./errors.ts";
import {
  requestJson,
  validateBaseUrl,
  validateClientOptions,
  type ClientOptions,
} from "./http.ts";
import type {
  CapabilityNegotiation,
  CreateGrantOptions,
  GatewayDiscovery,
  GrantResult,
  InvocationResult,
  InvokeOptions,
  OwnerOverview,
  PairingResult,
} from "./types.ts";

export interface GatewayClientOptions extends ClientOptions {
  /** Paired bearer token from `pair()` (or a previously stored one). */
  accessToken?: string;
  /** Separate owner credential; never given to the paired agent client. */
  ownerToken?: string;
}

const USER_AGENT = "core-nexus-gateway-sdk/0.1.0-alpha.1";

export class GatewayClient {
  readonly baseUrl: string;
  accessToken: string | undefined;
  ownerToken: string | undefined;
  readonly timeoutSeconds: number;
  readonly maxResponseBytes: number;
  connectionId: string | undefined;

  constructor(baseUrl: string, options: GatewayClientOptions = {}) {
    this.baseUrl = validateBaseUrl(baseUrl);
    const { timeoutMs, maxResponseBytes } = validateClientOptions(options);
    this.timeoutSeconds = timeoutMs / 1000;
    this.maxResponseBytes = maxResponseBytes;
    this.accessToken = options.accessToken;
    this.ownerToken = options.ownerToken;
    this.connectionId = undefined;
  }

  private async request(
    method: string,
    path: string,
    payload?: Record<string, unknown>,
    token?: string,
  ): Promise<Record<string, unknown>> {
    return requestJson({
      baseUrl: this.baseUrl,
      method,
      path,
      payload,
      token,
      timeoutMs: this.timeoutSeconds * 1000,
      maxResponseBytes: this.maxResponseBytes,
      userAgent: USER_AGENT,
    });
  }

  private requireOwnerToken(): string {
    if (!this.ownerToken) {
      throw new Error("ownerToken is required for this operation");
    }
    return this.ownerToken;
  }

  /** Read public capability metadata. No credential is sent. */
  async discover(): Promise<GatewayDiscovery> {
    const result = await this.request("GET", ".well-known/personal-agent-gateway");
    return result as unknown as GatewayDiscovery;
  }

  /**
   * Negotiate capabilities against what the gateway actually advertises
   * (blueprint §5): the intersection of requested and supported agent
   * capabilities. When `limitedMode` is true the caller may still
   * participate in a safe limited mode using only `supported`.
   */
  async negotiateCapabilities(requested: string[]): Promise<CapabilityNegotiation> {
    if (!Array.isArray(requested) || requested.some((item) => typeof item !== "string" || !item)) {
      throw new Error("requested capabilities must be a non-empty array of strings");
    }
    const discovery = await this.discover();
    const advertised = new Set(discovery.agentCapabilities ?? []);
    const supported = requested.filter((capability) => advertised.has(capability));
    const missing = requested.filter((capability) => !advertised.has(capability));
    return { supported, missing, limitedMode: missing.length > 0 && supported.length > 0 };
  }

  /** Exchange an owner-approved one-time pairing code for a bearer token. */
  async pair(pairingCode: string): Promise<PairingResult> {
    if (typeof pairingCode !== "string" || !pairingCode) {
      throw new Error("pairingCode is required");
    }
    const result = await this.request("POST", "v1/pairing/exchange", {
      pairingCode,
    });
    const token = result.accessToken;
    const connectionId = result.connectionId;
    if (typeof token !== "string" || typeof connectionId !== "string") {
      throw new GatewayError(502, "INVALID_PAIRING_RESPONSE", "Gateway pairing response was incomplete.");
    }
    this.accessToken = token;
    this.connectionId = connectionId;
    return result as unknown as PairingResult;
  }

  /** Create a narrow owner-approved grant for one project and purpose. */
  async createGrant(options: CreateGrantOptions): Promise<GrantResult> {
    const ownerToken = this.requireOwnerToken();
    const payload: Record<string, unknown> = {
      connectionId: options.connectionId,
      projectId: options.projectId,
      purpose: options.purpose,
      expiresAt: options.expiresAt,
      allowedCapabilities: options.allowedCapabilities ?? [],
      allowedProviders: options.allowedProviders ?? [],
      allowedModels: options.allowedModels ?? [],
      maxInputChars: options.maxInputChars ?? 4000,
      maxOutputChars: options.maxOutputChars ?? 12000,
      maxInvocations: options.maxInvocations ?? 20,
    };
    const result = await this.request("POST", "v1/grants", payload, ownerToken);
    return result as unknown as GrantResult;
  }

  /** Invoke the agent using only explicitly selected task context. */
  async invoke(options: InvokeOptions): Promise<InvocationResult> {
    if (!this.accessToken) {
      throw new Error("accessToken is required; pair this client first");
    }
    if (typeof options.inputText !== "string" || !options.inputText) {
      throw new Error("inputText must be a non-empty string");
    }
    if (!options.capability && !(options.provider && options.model)) {
      throw new Error("specify a capability or both provider and model");
    }
    const payload: Record<string, unknown> = {
      requestId: options.requestId ?? randomUUID(),
      sentAt: new Date().toISOString(),
      grantId: options.grantId,
      projectId: options.projectId,
      purpose: options.purpose,
      input: options.inputText,
    };
    if (options.capability) payload.capability = options.capability;
    if (options.provider) payload.provider = options.provider;
    if (options.model) payload.model = options.model;
    const result = await this.request("POST", "v1/invocations", payload, this.accessToken);
    return result as unknown as InvocationResult;
  }

  /** Revoke one grant using the owner credential. */
  async revokeGrant(grantId: string): Promise<Record<string, unknown>> {
    const ownerToken = this.requireOwnerToken();
    return this.request("POST", `v1/grants/${grantId}/revoke`, undefined, ownerToken);
  }

  /** Disconnect a paired installation using the owner credential. */
  async revokeConnection(connectionId: string): Promise<Record<string, unknown>> {
    const ownerToken = this.requireOwnerToken();
    return this.request("POST", `v1/connections/${connectionId}/revoke`, undefined, ownerToken);
  }

  /** Read owner-only connection, grant, and bounded audit metadata. */
  async ownerOverview(): Promise<OwnerOverview> {
    const ownerToken = this.requireOwnerToken();
    const result = await this.request("GET", "v1/owner/overview", undefined, ownerToken);
    return result as unknown as OwnerOverview;
  }
}
