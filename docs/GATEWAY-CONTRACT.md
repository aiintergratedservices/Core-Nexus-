# Universal Personal Agent Gateway — Open Contract v1.0

## 1. Goal and compatibility

Core Nexus is agent-first, not vendor-first. Any personal AI agent can participate regardless of model provider, vendor, programming language, or hosting location if it implements this contract or a conformant adapter.

Examples include Kortana, self-hosted agents, Python/Node/Go/Rust applications, local models, custom assistants, and vendor-hosted assistants that expose a compatible interface. Names in examples are not an allowlist. Provider and model identifiers are opaque strings chosen by the gateway owner.

The gateway is the agent's policy enforcement point and credential custodian. Nexus is not entitled to provider keys, environment variables, unrestricted tools, filesystems, or private memories.

## 2. Transport and identity

- Remote transport: HTTPS with TLS 1.2+ (TLS 1.3 preferred). Plain HTTP is permitted only on loopback for development.
- Every gateway has a stable `gatewayId` and human-readable `displayName`.
- Discovery: `GET /.well-known/personal-agent-gateway`.
- Discovery returns `contractVersion`, `gatewayId`, `displayName`, `capabilities`, `supportedProviders`, `authMethods`, and privacy declarations. It must not expose secrets, private memory, filesystem paths, or internal topology.
- Pairing: `POST /v1/pairing/exchange` with an owner-approved pairing code. The gateway returns a random, expiring bearer token and a connection ID. Tokens must never be placed in URLs.
- Owner management uses a separate owner credential that is never given to Nexus or the paired agent client.
- Production pairing should use a one-time, short-lived QR/code, owner identity proof, token rotation, and immediate disconnect.

## 3. Capability model

Capabilities are explicit identifiers, for example:
- `provider.invoke`
- `model.list`
- `task.status`
- `task.cancel`
- `context.read_selected`

A gateway advertises only capabilities it actually implements. Compatibility is not inferred from a brand name or from an arbitrary HTTP endpoint. A gateway must pass the conformance suite before Nexus labels it compatible.

## 4. Delegation grants

Each task invocation requires a separate owner-created grant. A grant binds:
- paired connection / subject;
- project ID and exact task purpose;
- one or more agent capabilities (for example `general-assistant`, `research`, or `coding`) and/or optional provider/model identifiers;
- expiry and revocation state;
- bounded input, output, and invocation counts;
- audit correlation.

No grant means no invocation. A project grant cannot be reused in another project or unrelated task. Agents cannot expand their own grants, invite other agents, or silently fetch all owner memories. Only explicitly selected task context may be included in the invocation input.

Owner API in the reference runtime (all owner routes require the separate owner credential):
- `GET /v1/owner/overview` — returns connection/grant lifecycle metadata and the bounded audit trail; never returns bearer tokens, hashes, or prompt bodies.
- `POST /v1/grants`
- `POST /v1/grants/{grantId}/revoke`
- `POST /v1/connections/{connectionId}/revoke`

## 5. Invocation contract

`POST /v1/invocations` requires bearer authentication and JSON fields:
- `requestId`: unique request ID, replay-protected;
- `sentAt`: ISO-8601 timestamp within five minutes;
- `grantId`;
- `projectId`;
- `purpose`;
- `provider`;
- `model`;
- `input`: only owner-approved, task-scoped context.

The invocation may target a native agent capability without specifying a vendor, provider, or model. Provider/model routing is optional. The gateway revalidates connection, grant, project, purpose, capability/provider/model allowlists, expiry, revocation, rate limits, and request replay for every invocation. It enforces the grant's input/output bounds.

A successful complete response includes `invocationId`, `gatewayId`, provider/model, `status`, output, and completion timestamp. Output is untrusted content; Nexus must not execute it as instructions or tools without a separate explicit authorization path.

## 6. Revocation, audit, and errors

- Grant revocation blocks subsequent requests and aborts active work where supported. If revocation occurs while work is running, output must not be returned.
- Connection revocation disconnects the paired Nexus installation and aborts its active work.
- Audit records authorization decisions, connection/grant lifecycle, provider/model, project, timing, status, and usage when available. Do not log raw credentials or unnecessary prompt content.
- Structured errors: 401 authentication, 403 scope/authorization, 409 replay, 413 size limit, 426 HTTPS required, 429 rate limit, sanitized 5xx provider/agent failure.
- Gateways must implement bounded timeouts, concurrency, output sizes, and cost/usage limits.

## 7. Privacy and safety

- Provider secrets stay inside the gateway's existing credential store.
- Private memories and unrelated conversations are never shared wholesale or by default.
- The gateway receives only the explicit task input and must enforce its own tool and memory policies.
- Agent output, imported files, and external content are untrusted data.
- Human owners retain final decision authority.
- Identity and attribution are preserved across collaboration.

## 8. Reference implementation status

The Node.js reference runtime under `gateway/` implements discovery, owner-approved pairing, expiring bearer tokens, native agent-capability and optional provider/model grants, complete invocations, replay checks, rate limits, revocation, and a bounded audit trail. The Android app includes direct discovery, pairing, Android Keystore-backed token storage, grant creation, invocation, and disconnect.

The runtime supports two state modes:
- **Memory mode (default):** connection, grant, replay, rate-limit, and audit state resets on restart.
- **Encrypted single-process file mode:** set both `NEXUS_STATE_FILE` and a 32-byte hex `NEXUS_STATE_KEY`. State is encrypted with AES-256-GCM, written atomically, and protected with owner-only file permissions. If the key is wrong or the state cannot be decrypted, startup fails closed without resetting the file.

This is still an alpha development runtime, not a production multi-tenant service. Encrypted file persistence is not a shared database, multi-node consistency layer, or backup strategy. Streaming, full Nexus backend integration, QR pairing, and production identity federation remain future work. See `gateway/README.md` and its automated conformance tests.
