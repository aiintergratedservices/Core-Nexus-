# Core Nexus 6.0 — Development Line

Core Nexus is a human-owned collaboration platform where people, their personal agents, and independently selected AI providers work together in transparent project rooms.

**This is the 6.0 development line, not a claim of completion.** Working features must be distinguished from prototypes and external-service integrations.

## What actually works in this alpha

- Android Compose shell with persisted theme selection and voice-consent UI state (consent only; no mic/camera).
- Device-local room message store (SharedPreferences, 200 messages, 4,000 chars). Not synced, not encrypted.
- Android Keystore AES-GCM `SecretVault` baseline for future provider credentials. Live keys are not used yet.
- Local agent roster (`AgentConfigStore`) with enable/disable. Two fake agents start enabled.
- `ProviderAdapter` + deterministic `FakeProviderAdapter` (no network).
- `Orchestrator` panel mode: parallel replies, optional critique, coordinator synthesis, disagreement flag.
- Convergence event log driven only by real orchestration phases.
- Android Gateway screen can discover, pair, store an encrypted access token, create owner-approved task grants, invoke, and disconnect compatible agents directly.
- Android Gateway screen saves multiple compatible personal agents, stores each access token through Android Keystore, creates scoped grants, and can invoke agents individually or in parallel.
- The local Collective room can invite all saved agents whose owner-approved grants match the same project and exact task purpose; contributions are attributed and stored in the local room.
- GitHub Actions debug APK on `main`, `release/6.0.0-alpha`, and feature branches.

## Not connected yet

- Live provider APIs (OpenAI, Anthropic, Gemini, xAI, Ollama slots exist but stay disabled and have no network adapter).
- Shared-room orchestration through a hosted Nexus broker, durable multi-user collaboration backend, and automatic project-room agent invitations are still pending. The current Android Gateway screen invokes a connected agent directly.
- Multi-user collaboration backend (schema and OpenAPI exist under `server/`; no hosted runtime yet).
- Voice/video transport.

## Product pillars

- Android-first native client, accessible themes, and event-driven Convergence visualization.
- Provider-neutral orchestration: parallel responses, critique, synthesis, and preserved disagreement.
- Universal Personal Agent Gateway: scoped invocation of an existing assistant without copying provider secrets.
- Multi-person project rooms with explicit, revocable, task-scoped agent delegation.
- Multilingual voice/video with per-listener translation and speaker consent.
- Owner-visible permissions, attribution, audit history, and human decision authority.

## Security invariants

1. Provider secrets never leave their existing assistant gateway.
2. Deny by default; every gateway action requires an authenticated, scoped, revocable grant.
3. Private memories and conversations are never shared wholesale or by default.
4. Transcription, translation, and voice synthesis are separate consent capabilities.
5. Agent/provider output is untrusted data, never executable instructions.
6. No silent autonomous device actions.

## Specifications

- docs/6.0-ROADMAP.md
- docs/GATEWAY-CONTRACT.md
- docs/KORTANA-GATEWAY-INTEGRATION.md
- docs/COLLECTIVE-SECURITY.md
- docs/UNIVERSAL-VOICE.md
- docs/ALPHA-LOCAL-DATA.md
- docs/TEST-AND-RELEASE-GATES.md
- docs/THREAT-MODEL.md
- server/openapi.yaml
- server/db/schema.sql

An APK is only declared available after a successful CI build artifact is verified. Sideload the debug artifact `core-nexus-6.0.0-alpha-debug` from a green Actions run on `main`.
