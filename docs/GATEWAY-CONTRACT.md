# Universal Personal Agent Gateway — Contract v1

## Purpose and trust
Core Nexus may invoke a compatible personal assistant's configured providers without copying, exporting, or displaying API credentials. The assistant remains credential custodian and policy enforcement point. Nexus is untrusted until authenticated and authorized. Responses are untrusted content and must never be executed as instructions. Arbitrary assistants are not assumed compatible; capability discovery is mandatory.

## Transport and authentication
Production transport requires HTTPS with TLS 1.2+ (TLS 1.3 preferred). Pairing begins with an owner-approved one-time code or QR payload. Exchange it for a short-lived access token bound to the Nexus installation and owner. Tokens are audience-bound, scoped, expiring, revocable, and never placed in URLs. Requests carry unique nonce/request ID and timestamp; reject replayed/stale requests. Support key rotation and disconnect/revocation. Store Nexus-side tokens using Android Keystore-backed encryption.

## Capability discovery
GET /.well-known/personal-agent-gateway returns contract_version, gateway_id, display_name, owner_subject, capabilities (provider.invoke, model.list, task.status, task.cancel), supported provider/model identifiers, limits, auth_methods, and privacy_policy_uri.

Discovery must not expose provider keys, environment variables, filesystem paths, private memory, or unrestricted tool access.

## Invocation
POST /v1/invocations accepts request_id, provider, model, input, purpose, optional project_id, owner-issued delegation_grant, bounded limits, and response_mode (complete or stream).

Before invoking a provider, validate owner, grant, provider allowlist, project scope, purpose, limits, expiry, nonce, and revocation.

Responses include invocation_id, gateway_id, provider, model, status, output or stream reference, usage/timing when available, sanitized policy decisions/errors, and timestamps.

## Delegation grant
An owner-approved grant contains grant ID, issuer, subject (Nexus installation), audience (gateway), allowed provider/model identifiers, project and task purpose, allowed data categories, request/output limits, expiry, revocation state, and audit correlation ID.

No grant means no invocation. A project grant never authorizes unrelated conversations or memories.

## Revocation, audit, errors
Check revocation on every invocation and stream continuation. Audit authorization, scope, provider/model, project, timestamp, result, and revocation; never log raw secrets or unnecessary prompt content. Use structured 401 (auth), 403 (scope), 409 (replay), 429 (rate limit), and sanitized 5xx (provider failure).

## Compatibility
A gateway must pass conformance tests before being labeled compatible. Direct provider-key configuration remains optional fallback, protected by Android Keystore-backed encryption.
