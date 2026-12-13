/**
 * Typed, sanitized Core Nexus errors.
 *
 * The error carries only the HTTP status and the structured `code`/`message`
 * the server returned. It never includes credentials, tokens, pairing codes,
 * or request bodies.
 */
export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(`${code} (${status}): ${message}`);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
  }
}

/** The hosted Collective API returns the same structured error shape. */
export type CollectiveError = GatewayError;
export { GatewayError as CoreNexusError };
