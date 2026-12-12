# Core Nexus 6.0 — Architecture and Verified Status

This document is the status source of truth for the 6.0 alpha. It separates implemented code, CI-verified behavior, external configuration, and features that are still planned.

## Android client

### Implemented
- Kotlin/Jetpack Compose application shell and six persisted themes.
- Android Keystore-backed AES-GCM `SecretVault` for provider and gateway credentials.
- Provider-neutral `AiProvider`, `ProviderRequest`, and sealed `ProviderResult` contracts.
- Live single-provider completion adapters:
  - OpenAI-compatible chat completions.
  - Anthropic Messages API.
  - Google Gemini generateContent API.
- Shared HTTP safeguards: HTTPS-only endpoints, redirects disabled, 15-second connect and 60-second read timeouts, 4,000-character prompt cap, 8,192-token maximum, 256 KiB response cap, off-main-thread transport, cancellation propagation, and credential redaction.
- Single-provider local room turn with attributed response and typed error entries.
- Local multi-agent panel path with parallel agent responses, optional critique, coordinator summary, disagreement indicator, and Convergence phase events. This panel path is not yet equivalent to multi-provider live orchestration.
- Gateway discovery, owner-approved pairing, encrypted per-gateway token storage, scoped grants, direct invocation, and disconnect.
- Hosted Collective UI for authenticated projects, members, invitations, delegations, voice sessions/consent, and owner-mediated cross-device tasks.
- Voice-consent switches and save action remain locked until the authenticated participant's saved consent has loaded successfully. Retrieval failure keeps controls locked and offers retry.

### Tests
JVM tests cover provider request/response parsing, credential redaction, endpoint and payload validation, response bounds, and orchestration attribution/error behavior. Android CI runs `testDebugUnitTest` and assembles a debug APK.

## Universal Personal Agent Gateway

### Implemented
- Provider-neutral Node.js reference runtime and documented Open Contract v1.0.
- Discovery, owner-approved pairing, expiring bearer tokens, project/task/capability/provider/model-scoped grants, bounded invocation, replay/timestamp checks, rate limits, revocation, and audit.
- Optional AES-256-GCM encrypted single-process state-file persistence. Memory mode remains the default; encrypted file mode is not a multi-node shared database or backup solution.
- Android direct gateway pairing and per-owner encrypted token storage.
- Contract is brand-neutral; self-hosted, open-source, hobby-built, and commercial agents can implement it.

### Not yet implemented
- Hosted multi-node gateway broker and durable distributed grant/token state.
- Background task execution when an agent owner's device is offline.
- QR pairing, identity federation, SDKs in multiple languages, and public conformance badge/compatibility directory.
- Production-grade outbound network egress controls and independent gateway security assessment.

## Hosted Collective API and database

### Implemented in the repository
- Stateless Vercel Node.js API using Supabase Auth to verify bearer JWTs.
- Database calls use the public Supabase key plus the caller's JWT; the API does not require a service-role key.
- Supabase migrations for owner identity, project rooms, memberships, invitations, participant attribution, delegation, audit, voice session/consent, and cross-owner agent tasks.
- PostgreSQL RLS and owner-checking RPCs enforce project and task authorization.
- API endpoints include project CRUD, messages, members, invitations, delegation/revocation, participant bootstrap, gateway participant registration, safe agent grant discovery, agent task lifecycle, voice sessions, and per-participant consent retrieval/update.
- Cross-owner task queue supports bounded task input, exact-purpose active delegation checks, owner-side claim/execute, completion/failure/cancel, expiry, audit, attributed result message, and Supabase Realtime task notifications.
- Task input is visible to active project members; users must not submit secrets or unrelated private memory into a shared task.

### Verified CI
The merged task-queue milestone passed:
- Hosted API TypeScript type-check and API tests.
- PostgreSQL 16 base schema/RLS migration application.
- Existing multi-owner tenant isolation/delegation tests.
- New cross-owner agent task queue tests.
- Android unit tests and debug APK assembly.

### External configuration still missing
- The connected Vercel project currently has no environment variables configured.
- No Supabase project is attached to the Vercel project's runtime configuration.
- Therefore the hosted API code can build and its public health route can respond, but authenticated collaboration requests return `503 BACKEND_NOT_CONFIGURED` until a non-production Supabase project is connected and its public URL/key are configured.
- CI uses an isolated PostgreSQL environment. It does not prove that production migrations have been applied or that production auth, realtime, and RLS settings are correct.

## Provider support

### Implemented
- OpenAI, Anthropic, and Gemini direct single-provider adapters.
- OpenAI-compatible adapter can serve as a base for additional providers, but provider-specific model catalogs, endpoint presets, error handling, and conformance tests are not yet complete.

### Planned
- xAI, DeepSeek, Mistral, Ollama/local model support, and user-defined OpenAI-compatible endpoints.
- Multi-provider parallel execution from one live room prompt.
- Streaming responses, cancellation, retry/backoff, provider health, usage/cost tracking, and budget controls.
- Prefer a connected personal gateway when available so users do not have to duplicate provider API keys. Direct provider-key entry remains an optional fallback.

## Universal Voice and video

### Implemented
- Hosted voice-session records.
- Per-participant, per-session consent persistence/retrieval for transcription, translation, speech synthesis, and voice-preserving dubbing.
- Dubbing requires separate synthesis consent.

### Not implemented
- Live audio/video transport, speaker diarization, streaming ASR, automatic translation, per-listener translated audio/captions, TTS routing, low-latency turn-taking, or voice-preserving dubbing.
- A voice-session record or consent switch is not a live calling feature.

## Commercial product readiness

Not yet implemented or verified:
- Billing, subscriptions, usage quotas, and workspace administration.
- Public agent directory/marketplace and builder onboarding SDKs.
- Data export, retention controls, deletion UX, backups/restore drills, and customer support tooling.
- Production observability, alerting, abuse prevention, incident response, and independent security assessment.
- Signed production APK, Play distribution, and physical-device acceptance.

## Build commands

From repository root:

```sh
npm install
npm run typecheck:api
npm run test:api
```

Gateway:

```sh
cd gateway
npm install
npm test
```

Android:

```sh
./gradlew testDebugUnitTest
./gradlew assembleDebug
```

## Release rule

A successful CI artifact proves that the tested source revision passed the listed automated checks and produced a debug APK. It does not prove production backend configuration, production data migrations, physical-device usability, legal readiness, or commercial release readiness.
