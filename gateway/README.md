# Universal Personal Agent Gateway (reference runtime)

This is the first runnable, provider-neutral gateway implementation for Core Nexus. It is **not limited to OpenAI, Anthropic, or Google**. Any personal assistant can participate if its owner (or developer) implements the small adapter interface and the open HTTP contract.

## What makes an agent compatible

The agent host implements:
- `GET /.well-known/personal-agent-gateway` for public capability discovery.
- `POST /v1/pairing/exchange` for owner-approved pairing.
- `POST /v1/grants` and `POST /v1/grants/{id}/revoke` for owner-controlled, project/task-scoped grants.
- `POST /v1/invocations` for authenticated, scoped agent work.
- `POST /v1/connections/{id}/revoke` to disconnect an installation.

This reference server supplies those routes. A non-Node agent can implement the same contract in Python, Go, Rust, Java, Kotlin, or any language that can serve HTTPS. Provider identifiers and model identifiers are opaque strings; they are not hard-coded to brand names.

## Security model

- The agent remains the provider-credential custodian. Nexus never receives provider API keys.
- Pairing requires an owner-held one-time pairing code. The exchanged bearer token is random, expires, and is stored hashed. By default state is in memory; configure the encrypted state file and key below to preserve pairing/grants across restarts.
- Every invocation requires a separate owner-created grant bound to one paired Nexus connection, project, exact purpose, agent-capability or provider/model allowlists, expiry, and bounded input/output/invocation limits.
- Request timestamps must be within five minutes; request IDs are replay-protected.
- Grant and connection revocation abort active work where the adapter honors AbortSignal and suppresses output if authorization was revoked while work was running.
- Remote traffic requires HTTPS. The server permits loopback HTTP for local development. If deployed behind a TLS reverse proxy, set `NEXUS_TRUST_PROXY=true` only when the proxy strips and sets `X-Forwarded-Proto` itself.
- The adapter receives only the explicitly supplied input. It has no automatic access to private memories; the adapter author must not add broad memory/tool access.

## Quick start

Requires Node.js 20 or newer. No third-party npm packages are required.

1. Run the included credential-free smoke-test agent, or replace it with a narrow adapter for your own assistant. A custom adapter exports `async function invoke({ capability, provider, model, input, purpose, projectId, signal })`. It can run as a native agent capability without naming a model vendor, or optionally expose provider/model routes. It should route to the existing agent runtime without exposing provider keys or broad private memory.

2. Configure long random owner and one-time pairing secrets. Do not commit them:

```sh
mkdir -p "$HOME/.config/core-nexus-gateway" "$HOME/.local/share/core-nexus-gateway"
chmod 700 "$HOME/.config/core-nexus-gateway" "$HOME/.local/share/core-nexus-gateway"
[ -s "$HOME/.config/core-nexus-gateway/owner.token" ] || openssl rand -hex 32 > "$HOME/.config/core-nexus-gateway/owner.token"
[ -s "$HOME/.config/core-nexus-gateway/pairing.code" ] || openssl rand -hex 16 > "$HOME/.config/core-nexus-gateway/pairing.code"
[ -s "$HOME/.config/core-nexus-gateway/state.key" ] || openssl rand -hex 32 > "$HOME/.config/core-nexus-gateway/state.key"
chmod 600 "$HOME/.config/core-nexus-gateway/"*
export NEXUS_OWNER_TOKEN="$(cat "$HOME/.config/core-nexus-gateway/owner.token")"
export NEXUS_PAIRING_CODE="$(cat "$HOME/.config/core-nexus-gateway/pairing.code")"
export NEXUS_AGENT_ADAPTER="$PWD/gateway/examples/basic-agent.mjs"
export NEXUS_STATE_FILE="$HOME/.local/share/core-nexus-gateway/state.enc"
export NEXUS_STATE_KEY="$(cat "$HOME/.config/core-nexus-gateway/state.key")"
export NEXUS_GATEWAY_NAME="Example Personal Agent"
export NEXUS_AGENT_CAPABILITIES="general-assistant,research,coding"
export NEXUS_SUPPORTED_PROVIDERS="local-echo"
node gateway/src/cli.mjs
```

The included example accepts native capability `general-assistant` without a provider/model name, plus optional provider `local-echo` and model `echo-v1`. Replace the adapter and identifiers with the ones your agent supports. The pairing code is consumed on first successful pairing. Keep the same state key to preserve existing connections/grants across restarts; to pair a new installation, create a new state file and pairing code or use a future owner-managed pairing-rotation workflow. Store the owner token, pairing code, and state key securely. Do not delete or regenerate them while preserving the encrypted state file. The example shell commands keep these values in separate owner-only files under the Termux home directory.

The launcher binds to `127.0.0.1:8787` by default. For remote access, expose it only through a properly configured HTTPS reverse proxy or private network. Do not expose the development pairing code or owner token in logs, URLs, source control, or client-side code.

## Pair and authorize

Pairing exchange (the owner supplies the pairing code to the Nexus pairing flow):

```sh
curl -sS -X POST https://YOUR-GATEWAY/v1/pairing/exchange \
  -H 'Content-Type: application/json' \
  -d '{"pairingCode":"YOUR_OWNER_APPROVED_PAIRING_CODE"}'
```

The response contains an access token and `connectionId`. Treat the access token like a password. It is shown once.

Create a task-specific grant using the owner token. Use the exact project identifier and purpose the owner approves:

```sh
curl -sS -X POST https://YOUR-GATEWAY/v1/grants \
  -H "Authorization: Bearer $NEXUS_OWNER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "connectionId":"CONNECTION_ID_FROM_PAIRING",
    "projectId":"PROJECT_ID",
    "purpose":"Review the selected design brief",
    "allowedCapabilities":["general-assistant"],
    "expiresAt":"2027-01-01T00:00:00Z",
    "maxInputChars":4000,
    "maxOutputChars":12000,
    "maxInvocations":20
  }'
```

Invoke with the paired access token and grant. Every request uses a new request ID and a current timestamp:

```sh
curl -sS -X POST https://YOUR-GATEWAY/v1/invocations \
  -H "Authorization: Bearer PAIRED_ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "requestId":"REPLACE_WITH_A_NEW_UUID",
    "sentAt":"2026-12-10T23:00:00Z",
    "grantId":"GRANT_ID",
    "projectId":"PROJECT_ID",
    "purpose":"Review the selected design brief",
    "capability":"general-assistant",
    "input":"Only the owner-approved project context goes here."
  }'
```

Inspect owner-only connection, grant and audit metadata (the response excludes bearer tokens and prompt bodies):

```sh
curl -sS https://YOUR-GATEWAY/v1/owner/overview \
  -H "Authorization: Bearer $NEXUS_OWNER_TOKEN"
```

Revoke a task grant or disconnect a paired Nexus installation:

```sh
curl -X POST https://YOUR-GATEWAY/v1/grants/GRANT_ID/revoke -H "Authorization: Bearer $NEXUS_OWNER_TOKEN"
curl -X POST https://YOUR-GATEWAY/v1/connections/CONNECTION_ID/revoke -H "Authorization: Bearer $NEXUS_OWNER_TOKEN"
```

## Current alpha limitations — read before deployment

This reference runtime is a working protocol/dev server, **not a production-ready public service yet**:
- Without `NEXUS_STATE_FILE` and `NEXUS_STATE_KEY`, pairing tokens, grants, replay records, rate counters, and audit events are in memory and reset on restart. With both configured, the runtime encrypts state using AES-256-GCM, writes atomically with owner-only file permissions, and fails closed if decryption fails. This is single-process file persistence, not a multi-node database or production backup strategy.
- The initial runtime supports complete text responses, not streaming, tool delegation, media, or remote task cancellation.
- The Android app can discover, pair, create a grant, and invoke a gateway directly. Hosted Nexus broker integration and automatic agent participation in shared multi-user rooms are still pending.
- Pairing uses a configured owner code; production needs short-lived, one-time QR pairing, owner identity proof, and key rotation UX.
- Deploy behind TLS, use a private network or allowlisted ingress, rotate secrets, and perform an independent security review before public multi-tenant use.


### Bridge an existing HTTP agent

If an assistant already exposes an HTTP task endpoint, you can use the generic bridge adapter instead of writing a new server. Configure its verified endpoint and optional token, then set the adapter path:

~~~sh
export NEXUS_AGENT_ADAPTER="$PWD/gateway/examples/http-agent-adapter.mjs"
export NEXUS_AGENT_HTTP_ENDPOINT="https://YOUR-AGENT-HOST/verified-task-route"
export NEXUS_AGENT_HTTP_TOKEN="YOUR_LOCAL_AGENT_ACCESS_TOKEN"
~~~

The bridge sends a task-scoped JSON object containing request ID, capability, optional provider/model, prompt, purpose, and project ID. The endpoint must return JSON with a non-empty string field named `output`. Adapt the request/response mapping if your agent uses a different schema. The endpoint URL must be HTTPS or loopback HTTP; redirects and query-string credentials are rejected. Never point this at an unverified route. This generic adapter is not a claim that Kortana already exposes this exact schema.

## Android / Termux smoke test

See [TERMUX-QUICKSTART.md](TERMUX-QUICKSTART.md) for a separate-directory smoke test on the same Android device. It uses loopback port 8787 and the example agent only; it does not modify Kortana/K3 or prove Kortana integration.

## Conformance tests

```sh
cd gateway
npm test
```

The tests cover public discovery, native agent-capability invocation without a provider brand, provider/model routing, explicit pairing, project and provider/model scope denial, replay rejection, stale timestamps, owner revocation, and encrypted persistence across process restart. CI runs them on Node.js 22.

## Client SDKs

Dependency-free clients for the gateway contract and the hosted Collective API:

- **TypeScript/JavaScript** — [`typescript/`](typescript/) (`@core-nexus/gateway-sdk`):
  `GatewayClient` (contract v1.0, mirrors the Python SDK) plus
  `CollectiveClient` (hosted API v1: rooms, messages, invitations, agent
  task lifecycle, checkpoints). `npm --prefix gateway/typescript test`.
- **Python** — [`python/`](python/) (`core-nexus-gateway`): standard-library
  `GatewayClient` for the gateway contract. See its README.

