# Core Nexus 6.0 — Architecture and Verified Status

**Status source of truth for the 6.0 alpha.** This document distinguishes repository implementation, automated CI evidence, external-service configuration, and features that remain planned.

- Release line: `6.0.0-alpha.5`
- Android package: `com.corenexus.mobile`
- Android version code: `66`
- Main revision audited: `801ef3ed0f9c9ba9fa415de9db3da180dd8aec39`
- Current Android CI: [run 48904611316](https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611316)
- Current CodeQL: [run 48904611270](https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611270)

## Android client

### Implemented in source
- Kotlin/Jetpack Compose application shell with six persisted themes.
- Android Keystore-backed AES-GCM `SecretVault` for provider and personal-gateway credentials.
- Provider-neutral `AiProvider`, `ProviderRequest`, and sealed `ProviderResult` contracts.
- Live completion adapters for OpenAI-compatible chat completions, Anthropic Messages, and Google Gemini generateContent.
- Shared HTTP safeguards: HTTPS-only endpoints, redirects disabled, 15-second connect and 60-second read timeouts, prompt/token/response bounds, off-main-thread transport, cancellation propagation, and credential redaction.
- Optional direct-provider fallback UI supports selecting one or more configured OpenAI, Anthropic, and Gemini providers.
- The selected providers are invoked concurrently through bounded `Orchestrator.runMany`; per-provider messages/results/errors retain attribution and invocation ordering, and the room receives an aggregate success/partial-failure Convergence event.
- Gateway discovery, owner-approved pairing, encrypted per-gateway token storage, scoped grants, direct invocation, and disconnect.
- Hosted Collective UI for authenticated projects, members, invitations, delegations, voice sessions/consent, and owner-mediated cross-device tasks.
- Voice-consent controls remain locked until the authenticated participant's saved state loads; retrieval failure fails closed and allows retry.

### Important distinction
The separate local multi-agent demonstration panel still uses deterministic fake agents for parallel replies, critique, synthesis, and disagreement display. The direct-provider path is live provider fan-out. Live critique/synthesis across actual provider outputs is not yet implemented.

### Tests and build
- JVM tests cover provider parsing/headers, validation, credential redaction, response bounds, attribution/error behavior, and parallel fan-out ordering/concurrency.
- Android CI runs unit tests and assembles a debug APK.
- A successful CI artifact is not physical-device acceptance or a signed release.

## Universal Personal Agent Gateway

### Implemented
- Provider-neutral Node.js reference runtime and documented Open Contract v1.0.
- Discovery, owner-approved pairing, expiring bearer tokens, project/task/capability/provider/model-scoped grants, bounded invocation, replay/timestamp checks, rate limits, revocation, and audit.
- Optional AES-256-GCM encrypted single-process state-file persistence. Memory mode remains the default; file mode is not a multi-node database or backup system.
- Android gateway pairing and per-owner encrypted token storage.
- Brand-neutral contract intended for self-hosted, open-source, hobby-built, experimental, and commercial agents.

### Not yet implemented or independently verified
- Durable multi-node hosted gateway broker and distributed token/grant state.
- Background execution when the target owner's device is offline.
- Task lease/recovery/idempotent retry after process interruption.
- Generic hosted executor for non-Android self-hosted agents.
- QR pairing, identity federation, multi-language SDKs, sample-agent matrix, public conformance badge/directory.
- Production-grade outbound network egress controls and independent gateway security assessment.

## Hosted Collective API and database

### Implemented in the repository
- Stateless Vercel Node.js API using Supabase Auth to verify bearer JWTs.
- Database calls use the Supabase public publishable/anon key plus the caller's JWT. The API is designed not to require a service-role key.
- Supabase migrations for owner identity, project rooms, memberships, invitations, participant attribution, delegation/revocation, audit, voice session/consent, and cross-owner agent tasks.
- PostgreSQL RLS and owner-checking RPCs enforce project/task authorization.
- API endpoints cover project CRUD, messages, members, invitations, delegation/revocation, participant bootstrap, gateway participant registration, safe grant discovery, agent task lifecycle, voice sessions, and per-participant consent retrieval/update.
- Cross-owner task queue supports bounded task input, exact-purpose active delegation checks, owner-side claim/execute, completion/failure/cancel, expiry, audit, attributed result message, and Supabase Realtime task notifications.
- Task input is shared project data visible to project members; users must not submit secrets or unrelated private memory.

### Verified CI
- Hosted API TypeScript type-check and API tests passed on the integration milestone.
- PostgreSQL 16 base schema/RLS migrations and multi-owner/task-queue security tests passed in isolated CI.
- Current main Android CI and CodeQL passed on the main revision listed above.
- CI infrastructure is not a live Supabase environment and does not establish production data/configuration.

### External configuration still missing
The connected Vercel `core-nexus` project has a successful preview build, but its runtime environment variable list was empty at the latest configuration audit and no Supabase project was attached. The API therefore fails closed with `503 BACKEND_NOT_CONFIGURED` for authenticated collaboration requests until a dedicated non-production Supabase project is connected and `SUPABASE_URL` plus `SUPABASE_PUBLISHABLE_KEY` (or the legacy public anon key) are configured. Do not add a service-role key.

The migrations have not been verified against a live customer Supabase project. Before production, apply them to a dedicated non-production project first and test Auth, RLS, Realtime, cross-owner invitations, delegation/revocation, and task lifecycle using separate accounts.

## Provider support

### Implemented
- OpenAI-compatible, Anthropic, and Gemini direct completion adapters.
- Separate Android Keystore credential slots for the supported direct-provider fallback.
- Multi-select direct-provider UI and bounded concurrent fan-out with attributed results/errors and aggregate Convergence outcome.

### Planned
- Live peer critique, coordinator synthesis, and cross-provider disagreement analysis.
- Streaming responses, richer cancellation/retry/backoff UX, provider health checks, usage/cost tracking, and budget controls.
- Provider connection-test controls and configurable model/endpoint presets.
- xAI, DeepSeek, Mistral, Ollama/local models, and custom OpenAI-compatible endpoint conformance.

A compatible personal gateway remains the preferred provider path so owners do not have to duplicate API keys. Direct provider-key entry is an optional fallback.

## Universal Voice and video

### Implemented
- Hosted voice-session records.
- Per-participant, per-session consent persistence/retrieval for transcription, translation, speech synthesis, and voice-preserving dubbing.
- Saved consent loads before controls unlock; retrieval failure fails closed.
- Server-side voice-preserving dubbing requires separate synthesis consent.

### Not implemented
- Live audio/video transport, speaker diarization, streaming ASR, automatic translation, per-listener translated audio/captions, TTS routing, low-latency turn-taking, interruption/reconnect handling, or live dubbing.
- A session record and consent switch are not a live calling feature.

## Product, privacy, and commercial readiness

Not yet implemented or verified:
- Billing, subscriptions, quotas, workspace administration, and cost dashboards.
- Public agent directory/marketplace and full builder SDK/sample-agent program.
- User-facing data export, retention controls, deletion UX, and verified backup/restore.
- Production observability, alerting, abuse prevention, incident response, and independent security assessment.
- Signed production APK, Play distribution, physical-device acceptance, and full accessibility/performance validation.
- Privacy policy, terms, and operational support process suitable for a public production service.

Core Nexus should remain free during the initial community/alpha phase. Do not paywall basic participation or the ability to connect a compatible personal agent. Any later paid offerings must be transparent and should charge for optional hosted capacity/administration rather than private user data or undisclosed provider routing.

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

A successful CI artifact proves only that the tested source revision passed the listed automated checks and produced a debug APK. It does not prove live backend configuration, production migrations, physical-device usability, legal readiness, or commercial release readiness.
