# Core Nexus Gateway Reference Service

This isolated Node.js reference service implements the assistant-owned side of Universal Personal Agent Gateway Contract v1.

## What it does
- Publishes `/.well-known/personal-agent-gateway` capability discovery.
- Authenticates short-lived bearer tokens through an injected token resolver.
- Enforces owner, audience, project, task-purpose, provider/model, input-size, expiry, and revocation checks for every invocation.
- Rejects stale and replayed nonces and applies a per-subject request limit.
- Calls an injected provider adapter. Provider credentials remain inside that adapter / the assistant's existing vault.
- Emits metadata-only audit events and returns sanitized errors.

## Run tests
Requires Node.js 20 or newer:

```sh
npm test
```

## Integrate with an existing personal assistant
Create the server with durable implementations of `resolveAccessToken`, `loadGrant`, and `isRevoked`. Supply `providerInvoker` as a closure over the assistant's existing provider clients and secret vault. Never pass API keys in invocation payloads or expose them to Core Nexus.

The in-memory replay cache and rate limiter in this reference are suitable only for a single-process demonstration. Replace them with atomic shared storage before multi-instance or production deployment. Store grants and token fingerprints securely; rotate and revoke tokens. Put the service behind a trusted HTTPS/TLS 1.2+ reverse proxy, restrict network exposure, and configure proxy/body/time limits. Do not trust arbitrary forwarded headers from clients.

The reference service intentionally advertises only `provider.invoke`, the capability implemented here. Model discovery, streaming, task status/cancellation, pairing UX, persistent audit storage, and a production-grade distributed replay store remain follow-up work. This service is not yet a hosted public gateway and is not wired into the Android client.

## Security boundary
This is a reference implementation, not a security certification. The owner-controlled assistant remains the credential custodian and policy enforcement point. Responses are untrusted content. Do not execute returned text as instructions.
