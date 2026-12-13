/**
 * Shared HTTP transport for the Core Nexus SDKs.
 *
 * Dependency-free: uses the global `fetch` (Node >= 18). Redirects are never
 * followed, so a bearer credential can never be forwarded to another origin.
 * Responses are size-bounded and must be a JSON object.
 */
import { GatewayError } from "./errors.ts";

export interface RequestOptions {
  /** Validated base URL (trailing slash), from `validateBaseUrl`. */
  baseUrl: string;
  method: string;
  path: string;
  payload?: Record<string, unknown>;
  token?: string;
  timeoutMs: number;
  maxResponseBytes: number;
  userAgent: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Validate a base URL and normalize it to a trailing-slash origin/path.
 * Remote URLs must use HTTPS; plain HTTP is accepted only on loopback.
 * Credentials, query strings, and fragments are rejected outright.
 */
export function validateBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("base_url must be an absolute URL");
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname) {
    throw new Error("base_url must be an absolute HTTP(S) URL");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("base_url must not contain credentials, query, or fragment");
  }
  const loopback = LOOPBACK.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== "https:" && !loopback) {
    throw new Error("remote URLs must use HTTPS");
  }
  return parsed.href.endsWith("/") ? parsed.href : `${parsed.href}/`;
}

/** Join a validated base URL with a relative path; rejects traversal. */
export function joinPath(baseUrl: string, path: string): string {
  if (path.startsWith("/") || path.split("/").includes("..")) {
    throw new Error("path must be relative and cannot traverse directories");
  }
  return new URL(path, baseUrl).href;
}

function parseErrorBody(raw: string): { code: string; message: string } {
  try {
    const body: unknown = JSON.parse(raw);
    if (body !== null && typeof body === "object" && !Array.isArray(body)) {
      const error = (body as Record<string, unknown>).error;
      if (error !== null && typeof error === "object" && !Array.isArray(error)) {
        const record = error as Record<string, unknown>;
        return {
          code: typeof record.code === "string" ? record.code : "HTTP_ERROR",
          message: typeof record.message === "string" ? record.message : "Request failed.",
        };
      }
    }
  } catch {
    // Fall through to the generic error below.
  }
  return { code: "HTTP_ERROR", message: "Request failed." };
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new GatewayError(
        response.status,
        "RESPONSE_TOO_LARGE",
        "Response exceeded the configured size limit.",
      );
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/** Perform one JSON request and return the decoded JSON object. */
export async function requestJson(options: RequestOptions): Promise<Record<string, unknown>> {
  const { method, path, payload, token, timeoutMs, maxResponseBytes, userAgent } = options;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": userAgent,
  };
  let body: string | undefined;
  if (payload !== undefined) {
    body = JSON.stringify(payload);
    headers["Content-Type"] = "application/json";
  }
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(joinPath(options.baseUrl, path), {
      method,
      headers,
      body,
      // Never follow redirects: a bearer token must not leak to another origin.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(0, "CONNECTION_FAILED", "Could not reach the server.");
  }

  const raw = await readBoundedBody(response, maxResponseBytes + 1).catch((error: unknown) => {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(response.status, "INVALID_RESPONSE", "Could not read the response.");
  });

  if (response.status >= 300 && response.status < 400) {
    throw new GatewayError(response.status, "REDIRECT_NOT_FOLLOWED", "Redirects are not followed.");
  }
  if (response.status >= 400) {
    const detail = parseErrorBody(raw.slice(0, 16_384));
    throw new GatewayError(response.status, detail.code, detail.message);
  }
  if (raw.length > maxResponseBytes) {
    throw new GatewayError(response.status, "RESPONSE_TOO_LARGE", "Response exceeded the configured size limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GatewayError(response.status, "INVALID_RESPONSE", "Server returned invalid JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GatewayError(response.status, "INVALID_RESPONSE", "Response must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Options shared by both SDK clients. */
export interface ClientOptions {
  /** Per-request timeout in seconds. Default 15; must be > 0 and <= 300. */
  timeoutSeconds?: number;
  /** Maximum accepted response size in bytes. Default 1 MiB; 1 KiB – 10 MiB. */
  maxResponseBytes?: number;
}

export function validateClientOptions(options: ClientOptions): {
  timeoutMs: number;
  maxResponseBytes: number;
} {
  const timeoutSeconds = options.timeoutSeconds ?? 15;
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 300) {
    throw new Error("timeoutSeconds must be between 0 and 300 seconds");
  }
  const maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 10_485_760) {
    throw new Error("maxResponseBytes must be between 1 KiB and 10 MiB");
  }
  return { timeoutMs: timeoutSeconds * 1000, maxResponseBytes };
}
