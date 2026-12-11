# Core Nexus 6.0 — Provider & Orchestration Status

This document describes what the code does today and what is still planned. Anything not listed under
"Implemented" is not claimed to work.

## Implemented

- **Provider contract** (`data/AiProvider.kt`): `AiProvider.complete(ProviderRequest): ProviderResult`.
  Results are a sealed `Success` / `Error`, both carrying provider id, model id, and elapsed time.
  `ProviderRequest.toString()` redacts the API key.
- **Shared safeguards** (`ProviderHttpGuard`): HTTPS-only endpoints, redirects disabled, 15 s connect and
  60 s read timeouts, prompt capped at 4,000 characters, `maxTokens` range check, 256 KiB response cap,
  network work on `Dispatchers.IO`, cancellation rethrown, and error text redacted of the active key and
  `sk-…` / `AIza…` token patterns.
- **Adapters**
  - OpenAI-compatible (`ProviderClient.kt`): key in `Authorization: Bearer`, endpoint `/chat/completions`.
  - Anthropic (`AnthropicClient.kt`): key in `x-api-key`, endpoint `/v1/messages`, text blocks concatenated.
  - Google Gemini (`GeminiClient.kt`): key in `x-goog-api-key`, endpoint
    `…/v1beta/models/{model}:generateContent`, model id validated, `promptFeedback.blockReason` and empty
    candidates reported as typed errors.
- **Provider registry** (`data/ProviderRegistry.kt`): one list of configured providers, each bound to its
  `SecretVault` key slot. No keys are stored in code.
- **Credentials** (`data/SecretVault.kt`): AndroidKeyStore AES/GCM. Keys are entered on the device.
  Keys are never hardcoded, logged, or shown in UI text.
- **Orchestrator** (`orchestration/Orchestrator.kt`): `runSingle` executes one selected provider and returns
  an attributed `AgentTurn`. `AgentSpec` and `runAgent` reserve the slot model for multi-agent work.
- **Collective room** (`MainActivity.kt`, `data/LocalRoomStore.kt`): choose a configured provider, send a
  prompt, and see the user message and attributed reply in a device-local log. Failed turns are recorded as
  typed error entries. Legacy alpha-1 history is migrated on read.
- **Agents screen**: per-provider key entry, save, remove, and connection test.
- **Theme**: all six `NexusTheme` values are selectable and persisted.

## Tests

JVM unit tests (JUnit 4, `kotlinx-coroutines-test`, `org.json`) in `app/src/test/java/com/corenexus/mobile/`:

- `data/ProviderAdaptersTest.kt`: request payloads, header placement (key never in URL), response parsing,
  Gemini block and empty-candidate handling, malformed JSON, unsafe model ids, insecure endpoints, oversized
  prompts, transport-exception redaction, bounded response reader, `ProviderRequest.toString()` redaction.
- `orchestration/OrchestratorTest.kt`: attribution on success and error, request pass-through.

Run: `./gradlew testDebugUnitTest`

## Implemented since the initial status snapshot

- **Universal Personal Agent Gateway reference runtime** (`gateway/`): provider-neutral discovery, owner-approved pairing, expiring bearer tokens, project/task/provider/model-scoped grants, bounded invocations, timestamp/replay checks, rate limits, active-work abort on revocation, and a minimal audit trail. It accepts arbitrary provider/model identifiers and a local agent adapter; no brand-specific adapter is required. Node.js 20+, no third-party runtime dependencies.
- **Gateway CI**: Node.js 22 conformance tests cover discovery, generic invocation, pairing rejection, project/provider scope, replay protection, stale requests, in-flight revocation, and owner grant revocation.
- **Android Gateway client and local Collective bridge** (`data/GatewayClient.kt`, `data/GatewayConnectionStore.kt`, `MainActivity.kt`): discover and save multiple compatible gateways, pair each with an owner code, store each bearer token through Android Keystore `SecretVault`, create or register a 24-hour project/task/capability grant, and invite all saved agents with the same exact project/purpose scope into the local Collective room in parallel. Contributions retain agent attribution. Hosted remote room synchronization is still pending. Remote URLs require HTTPS; HTTP is allowed only for loopback testing.

## Not yet implemented

- Multi-agent turns across several configured agents in one room prompt.
- Room-level permissions, task scoping, and human approval gates.
- Additional adapters: xAI Grok, DeepSeek, Mistral, local Ollama, custom OpenAI-compatible base URLs.
- Streaming responses.
- Live voice and media transport.
- Hosted Nexus broker integration, shared-room agent orchestration, durable gateway token/grant/audit storage, streaming, and production identity federation. The direct Android gateway client and standalone Node.js reference runtime are alpha implementations. The runtime supports optional AES-256-GCM encrypted single-process state-file persistence; memory mode remains the default. A hosted multi-user database/broker is still absent.
