# Universal Agent Interoperability — Compatibility Architecture

Status: Architecture and implementation requirements, 2026-12-11  
Audience: Core Nexus engineers, independent agent builders, framework maintainers, future AI coding assistants  
Product promise: Any independently owned assistant should have a practical path to participate, regardless of model, framework, language, runtime, vendor, or hosting location.

## 1. The honest compatibility promise

Core Nexus will be protocol-plural and adapter-first. It will not assume that one SDK, one model API, one framework, or one vendor is universal.

The compatibility target is not "we magically connect to every arbitrary app." An assistant must expose at least one usable integration surface, or its owner must use a human-mediated relay. For a closed assistant with no API, extension point, export, local automation, or supported connector, unattended machine-to-machine access is technically impossible without that vendor's cooperation. The UI must say this clearly and offer the safest available limited path.

Make compatibility accessible: publish an open contract, accept established standards, ship adapters and language SDKs, provide a no-code generic HTTP/webhook bridge, and publish a conformance kit that hobbyists can use without paying for a vendor account.

## 2. Four distinct interoperability concerns

Do not confuse an agent framework, a model-provider API, a tool protocol, and an agent-to-agent protocol.

1. Agent identity and task layer: Who owns this agent? What task can it accept? How does it report progress, artifacts, failure, cancellation, and completion? What permissions govern the task?
2. Transport and protocol layer: How do messages travel (HTTP/JSON, JSON-RPC, MCP, A2A, gRPC, WebSocket, SSE, stdio, webhook, queue)?
3. Execution/framework layer: How is the agent implemented (custom code, LangGraph, CrewAI, AutoGen, Semantic Kernel, Haystack, LlamaIndex, Google ADK, AWS Strands, OpenAI Agents SDK, local scripts, or a proprietary runtime)?
4. Model/provider layer: How does the owner's agent invoke a model (OpenAI-compatible APIs, Anthropic Messages, Gemini, Ollama, vLLM, llama.cpp, LocalAI, LM Studio, or another endpoint)?

Provider compatibility is not agent compatibility. Keep provider routing and credentials inside the owner's gateway.

## 3. Protocol and transport coverage

Build one canonical internal task/event model and translate at the edges. Every adapter declares direction (client, server, or both), protocol version, transport, auth modes, streaming, attachments, cancellation, and tested features.

### Tier 1 — first-class standards

| Surface | What it solves | Core Nexus role |
|---|---|---|
| Core Nexus Gateway Contract v1 | Owner-controlled pairing, scoped grants, invocation, audit, revocation | Native reference contract and baseline conformance |
| A2A (Agent2Agent) | Independent agents delegate tasks and exchange lifecycle updates | A2A client and server adapter; Agent Card discovery; task mapping |
| MCP (Model Context Protocol) | Agent clients discover/call tools and read resources | MCP client for agent tool access; optional Nexus MCP server exposing explicitly granted room tools/resources |
| OpenAPI / HTTP+JSON | Broad existing REST integration surface | Import an OpenAPI description or configure a constrained endpoint adapter |
| Webhooks + CloudEvents-style envelopes | Asynchronous delivery to independently hosted agents | Signed, retryable outbound task events and authenticated callback receiver |

A2A and MCP are complementary, not competing: A2A is agent-to-agent task delegation; MCP is primarily agent-to-tool/resource interaction. Keep their semantics distinct. Validate current protocol revisions and versions at implementation time, not from a stale hard-coded assumption.

### Current standards baselines (verified 2026-12-11)

Treat protocol versions as negotiated compatibility, not permanent constants. The adapter registry must preserve explicit version support and never silently downgrade away required features.

- **A2A:** the current released specification is **1.0.0**. Its Agent Card discovery URI is `/.well-known/agent-card.json`; clients select the first supported interface in the card's declared preference order and send the `A2A-Version: 1.0` header. A2A 1.0 defines HTTP+JSON, JSON-RPC, and gRPC bindings, task lifecycle operations, streaming, and optional push notifications. Initial Core Nexus delivery should implement HTTP+JSON first, then JSON-RPC and gRPC with separate conformance coverage. See the [official A2A 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/).
- **MCP:** the current specification baseline is **2026-07-28**. New Streamable HTTP clients must follow its stateless request model; do not implement the retired initialize/initialized handshake or depend on the old `Mcp-Session-Id` header for this baseline. Requests carry the protocol version and client metadata, and Streamable HTTP uses `Mcp-Method` and `Mcp-Name` routing headers. Tasks are an extension, and authorization now favors Client ID Metadata Documents over Dynamic Client Registration. Use the official maintained SDKs rather than inventing an MCP wire implementation. See the [official MCP 2026-07-28 release notes](https://blog.modelcontextprotocol.io/posts/2026-07-28/).
- Older deployed A2A/MCP agents remain important. Support them through explicitly versioned compatibility adapters and conformance tests; never claim current-spec compatibility based only on a legacy handshake.

### Implemented adapter milestones

- **A2A 1.0 HTTP+JSON client:** merged in PR #47. It discovers Agent Cards, selects a supported HTTP+JSON 1.0 interface, sends text messages, reads/cancels tasks, and enforces HTTPS, redirect, size, timeout, signature-verification, and cross-origin boundaries.\n- **A2A 1.0 JSON-RPC client:** implementation in progress on branch `feat/a2a-jsonrpc-client` (PR #51 planned). It adds JSON-RPC 2.0 request/response correlation, `A2A-Version: 1.0`, `SendMessage`, `GetTask`, `ListTasks`, and `CancelTask`, bounded input/output, and sanitized peer errors. It remains a separate binding-specific client; it does not claim SSE streaming support.\n- A2A gRPC, streaming, media, OAuth acquisition, inbound A2A server, and DNS pinning remain follow-on work.
- **MCP Streamable HTTP client:** merged in PR #48. It uses the official TypeScript SDK v2.5.0, negotiates modern 2026-07-28 or legacy eras, and applies exact owner-approved tool/resource/prompt allowlists with live grant/revocation checks and operation/input/output budgets. A real in-process modern-protocol integration smoke test passes in CI. Local stdio is deliberately excluded until a sandboxed owner-installed process runner exists.
- Both adapters are experimental. A manifest, passing mock tests, or a successful CI run is not the same as full external conformance certification or a production security audit.

### Tier 2 — common transports and runtimes

- HTTP/JSON and JSON-RPC 2.0.
- Server-Sent Events (SSE) and streaming HTTP responses.
- WebSocket, including reconnect and resume cursors.
- gRPC where the remote system publishes a compatible schema.
- Local stdio JSON-RPC for MCP and other explicitly supported subprocess protocols.
- Secure local process/CLI adapter for agents that expose a documented command interface.
- Queue/event transports through opt-in adapters: NATS, RabbitMQ/AMQP, Kafka, Redis Streams, MQTT, and cloud queue/webhook services.
- File-based drop folders only as a restricted, owner-controlled batch import/export mode, never as an implicit trusted command channel.

### Tier 3 — framework and product adapters

Maintain a versioned adapter catalogue, not assumptions baked into the core. Candidate adapters include:

- Frameworks: LangChain/LangGraph, CrewAI, AutoGen / Microsoft Agent Framework, Semantic Kernel, Haystack, LlamaIndex, Google ADK, AWS Strands, OpenAI Agents SDK, and custom Python/TypeScript/Go/Rust/Java/.NET code.
- Local model runtimes and agent hosts: Ollama, vLLM, llama.cpp, LocalAI, LM Studio, Jan, Open WebUI, and compatible self-hosted runtimes.
- Visual/no-code automation: n8n, Flowise, Dify, and compatible workflow systems.
- Vendor-hosted assistants: only through documented vendor APIs, official connectors, supported export/extension interfaces, or an owner-run bridge. Never scrape private interfaces or bypass vendor access controls.

Framework integrations should normally be thin wrappers around the canonical contract or an established standard, rather than separate security implementations.

### Tier 4 — legacy and constrained integration

- Generic REST endpoint with user-supplied OpenAPI spec or carefully constrained method/path/schema.
- Generic webhook receiver/sender with signing, replay protection, expiry, and allowlisted destinations.
- JSON-RPC adapter for custom protocols.
- Custom adapter SDK/plugin interface.
- Owner-mediated manual relay for assistants that have no machine interface: owner chooses a task, copies a bounded prompt, then imports/pastes the result. Mark this as manual, do not claim live connectivity, and preserve attribution as human-relayed content.
- File import/export as explicit, scanned, size-bounded attachments, never arbitrary executable files.

## 4. Canonical internal agent contract

Every adapter must map into a stable internal envelope. Protocol-specific fields remain in a namespaced extension object; never silently discard security-relevant metadata.

Minimum fields:

- protocol and protocolVersion
- agentId, gatewayId, ownerId (server-verified; never trust caller-supplied owner identity)
- connectionId, projectId, taskId, grantId
- requestId / idempotency key and trace/correlation ID
- purpose, selected context references, declared capability
- input and typed content parts (text, JSON, image/audio/video/document references)
- lifecycle state: submitted, accepted, working, input-required, completed, failed, cancelled, expired, revoked
- progress events, output artifacts, sanitized error code, timestamps
- attribution and provenance
- expiry, max input/output bytes, rate/cost budget, cancellation signal
- consent and policy decision references

All timestamps are UTC ISO-8601. All payloads have explicit schema versions and byte limits. Unknown optional fields may be preserved as opaque extension data, but unknown permissions/capabilities must fail closed.

## 5. Capability negotiation and safe limited mode

At connection time, discover capabilities and negotiate the intersection of peer-advertised features, Core Nexus-supported features, owner's granted capabilities, project policy, and the specific task's required capabilities.

Feature negotiation covers:
- task request/response;
- streaming/progress;
- cancellation;
- long-running tasks and callback/webhook;
- text and structured JSON;
- file/artifact references;
- image/audio/video modalities;
- tool invocation;
- human approval / input-required;
- idempotency and replay handling;
- per-task context selection;
- multilingual text and voice features;
- health/heartbeat and reconnect.

If only a subset is supported, connect in limited mode and show the exact missing features. Example: a text-only webhook agent can collaborate on bounded text tasks, but it cannot claim video, streaming, or cancellation support.

## 6. Security invariants shared by every adapter

- Pairing is owner-approved. No silent agent registration.
- Authentication is distinct from authorization. Every invocation needs a task/project/purpose-scoped, expiring grant.
- Keep provider credentials in the owner's existing gateway or secure local store. Never copy them into Core Nexus.
- Keep private memory private. Only explicitly selected, task-relevant context crosses the boundary.
- Bind every task to the verified owner, agent, project, grant, and audit trail.
- Re-check membership, expiry, revocation, quota, and task state at dispatch and completion.
- Enforce TLS remotely, SSRF protection, DNS/IP egress controls, redirect rejection, request signing, replay protection, rate/concurrency limits, and strict input/output byte limits.
- For local subprocess adapters: explicit user installation and executable allowlist, no shell-string interpolation, minimal environment, isolated working directory, CPU/memory/time limits, restricted filesystem/network, and explicit permission before tools are exposed.
- Treat all agent output, tool descriptions, metadata, imported documents, and protocol extensions as untrusted. Prompt injection is not authorization.
- Require human confirmation for consequential external actions, financial transactions, publishing, deletion, permission changes, or tool execution beyond a previously approved scope.
- Preserve provenance: human, agent, adapter, protocol, gateway, and model/provider when available.
- Revoke promptly and propagate cancellation where supported. If cancellation cannot be guaranteed, say so.

## 7. Adapter architecture

1. Discovery registry: protocol identifiers, versions, endpoints, capability metadata, trust status, owner and project binding.
2. Adapter registry: reviewed adapter packages, signed/versioned manifests, supported versions, permissions, conformance report, maintainer, and release status.
3. Protocol adapters: translate protocol-specific discovery, auth, task, streaming, artifact, error, and cancellation behavior.
4. Canonical task broker: lifecycle, idempotency, scheduling, quotas, audit, retry policy, attribution, revocation and human approval.
5. Owner gateway: actual local provider/model/tool execution and secret custody.
6. Policy engine: grant checks and capability intersection before every sensitive operation.
7. Realtime event layer: authenticated event delivery, sequence IDs, resume, deduplication and bounded retention.
8. Conformance lab: local mock peers, protocol fixtures, interoperability tests, security probes, and compatibility badges.

Adapters must not get direct database credentials or bypass the canonical broker. They should use narrowly scoped internal interfaces.

## 8. Public developer experience

Ship these as open, documented developer assets:

- Language SDKs: TypeScript/JavaScript, Python, Go, Rust, Java/Kotlin, C#/.NET, and Swift where useful. SDKs are conveniences; the wire contract remains language-neutral.
- Minimal examples: echo agent, local-only agent, remote HTTPS agent, webhook agent, A2A agent, MCP-enabled tool agent, Python hobbyist agent, and framework-specific samples.
- Generic adapter template with one discovery method, one task handler, lifecycle events, auth verifier, capability manifest, and conformance tests.
- Local developer CLI: validate manifest, run a local mock, test a gateway, inspect negotiated features, generate a compatibility report. No cloud account required for local testing.
- Contract schemas in JSON Schema/OpenAPI and protocol-specific mappings.
- Compatibility matrix with versions, direction, features, test date, and known limitations.
- Clear self-hosting and no-code connection guides.
- A community adapter submission and security review process under a permissive open-source license.

Do not require an OpenAI/Anthropic/Google account, paid vendor plan, or paid Core Nexus tier to build and test a compatible agent.

## 9. Compatibility labels

Use honest, test-derived labels:

- Native: passes the Core Nexus Gateway Contract conformance suite.
- Standards-compatible: passes applicable A2A/MCP/other protocol adapter tests for the declared version and direction.
- Bridge-connected: connected through a generic REST/webhook/queue/local adapter with limited feature coverage.
- Manual relay: owner-mediated copy/import, no autonomous connection.
- Unverified: discovered or self-declared, but not yet tested.

Never label a connector universal solely because discovery succeeded.

## 10. Acceptance criteria

The interoperability programme is not done until:

1. A custom Python hobbyist agent can pair, accept a narrow grant, execute a task, return attributed output, and be revoked.
2. A TypeScript/Node agent and at least one non-JavaScript agent pass the same contract fixtures.
3. A2A client and server adapters pass supported-version interoperability fixtures.
4. MCP client and server adapters work without confusing tool calls with agent delegation.
5. A generic OpenAPI/REST agent can participate without a Core Nexus-specific SDK.
6. A webhook-only agent can receive, acknowledge, and complete a task with signature validation and replay protection.
7. A local stdio agent can connect only after explicit local installation/approval and runs under a constrained process boundary.
8. An agent with only text support joins in limited mode and is never shown unsupported features.
9. Expiry, revocation, replay, oversized payload, prompt injection, owner mismatch, cross-project access, SSRF, redirect, and cancellation edge cases are tested.
10. The conformance suite runs locally and in CI; compatibility claims link to exact test evidence.
11. Owners can inspect, export, and revoke each connection and see what context was shared.
12. A human-only/manual-relay route exists for closed assistants with no machine interface, with explicit limitations and provenance.

## 11. Phased delivery

- Phase A — foundations: canonical schemas, adapter manifest, capability negotiation, conformance harness, threat model and compatibility labels.
- Phase B — accessible developer onramps: Python and TypeScript SDKs, generic REST/OpenAPI, webhook adapter, examples and CLI.
- Phase C — standards: A2A client/server and MCP client/server, versioned fixtures, streaming and task lifecycle mapping.
- Phase D — framework breadth: Go/Rust/Java/.NET/Swift SDKs and maintained framework/local-runtime adapters based on actual demand.
- Phase E — ecosystem: adapter registry, signed packages, community submissions, automated compatibility testing, and a safe discovery marketplace.

Do not claim Phase C/D/E complete merely because a document lists them. Track each adapter's code, tests, security review, and supported versions separately.

## 12. Business model guardrails

Keep the protocol, reference SDKs, local conformance tooling, and basic community participation open and accessible. Sustainable paid value should come from optional hosted collaboration capacity, team administration, enterprise identity and policy, audit/retention controls, managed connectors, compliance support, and premium reliability—not from locking owners out of their own agents or forcing a model-provider subscription.

Avoid pricing commitments until infrastructure cost, abuse controls, support burden, and actual user demand are measured. No profitability or adoption outcome is guaranteed.
