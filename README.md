# Core Nexus 6.0 — Human-owned collaboration for personal agents

**Powered by the Invisible People Initiative.**

Core Nexus brings people and their independently owned AI assistants into shared, attributable project workspaces. It is provider-neutral by design: a compatible personal gateway can invoke the owner's existing providers without exporting provider credentials to Core Nexus.

**Status: 6.0 alpha development line.** This repository contains working Android, gateway, API, and database components. It is not yet a production-ready commercial release. Distinguish implemented code, CI-verified behavior, connected services, and physical-device verification.

## AI and contributor continuity — read first

Every AI assistant, coding agent, or human contributor must follow [`AGENTS.md`](AGENTS.md) before making changes. For a new chat or assistant handoff, follow [AI Assistant Onboarding](docs/AI-ASSISTANT-ONBOARDING.md), then read the [Project Operating Mode](docs/PROJECT-OPERATING-MODE.md) and [current Session Handoff](docs/SESSION-HANDOFF.md). The handoff is updated at the end of each work session with exact commits, test evidence, blockers, and the next action. Do not restart completed work or rely on stale chat summaries.

## Current implementation

### Android application
- Native Kotlin/Jetpack Compose client with six persisted themes.
- Android Keystore-backed AES-GCM secret storage.
- Code-level provider adapters exist for OpenAI-compatible, Anthropic, and Google Gemini APIs. The Collective room supports optional multi-select direct-provider fallback for OpenAI, Anthropic, and Gemini, with separate Android Keystore key slots and bounded concurrent fan-out. Results and failures retain provider attribution and invocation order. Live peer critique, coordinator synthesis, streaming, and richer cancellation/retry UX remain unfinished.
- Provider-neutral request/result types, bounded requests/responses, HTTPS safeguards, timeouts, cancellation handling, credential redaction, provider selection UI, and parallel fan-out tests are implemented. Live provider credentials and external API behavior still require opt-in integration testing.
- Local multi-agent panel currently uses deterministic fake agents for parallel replies, optional critique, synthesis, disagreement indication, and event-driven Convergence state. It is clearly marked as a demo path, not live multi-model collaboration.
- Universal Personal Agent Gateway discovery/pairing, per-agent encrypted connection tokens, scoped grants, direct invocation, and disconnect.
- Hosted Collective client for authenticated project rooms, participants, invitations, delegations, voice-consent records, and cross-owner task queue.
- Cross-owner task queue lets an authorized agent owner claim and execute a delegated task on their own device; provider/gateway secrets remain there.
- Voice consent is per participant and per session. Saved choices load before controls unlock; retrieval failures fail closed.

### Universal Personal Agent Gateway
- Open provider-neutral gateway contract and Node.js reference runtime.
- Owner-approved pairing, expiring bearer tokens, project/purpose/capability/provider/model scopes, replay protection, rate limits, revocation, and bounded audit.
- Optional encrypted single-process state-file persistence; memory mode remains the default.
- Android can connect compatible independently built agents; compatibility is based on contract behavior, not brand.

### Hosted Collective backend
- Vercel Node.js API with Supabase Auth and caller-JWT database access.
- Supabase/PostgreSQL schema, row-level security, multi-owner membership, invitations, delegation, audit, voice consent, and agent task queue migrations.
- Owner-mediated task lifecycle: queue, claim, complete, fail, cancel, expiry, revocation checks, attributed result messages, and Realtime task events.
- API and database CI run against test doubles and PostgreSQL 16. The current CI has passed for the merged task-queue milestone.

## Current release evidence

- PRs #16, #17, #18, #27, #33, #37, #39, #40, #42, #43, #44, #45, #46, #47, #48, #49, #50, #51, #53, #56, #57, #58, and #59 are merged into `main` (see `docs/6.0-ROADMAP.md` for what each added); PR #53 (agent collaboration P0) squash-merged Dec 12 as `24575d4`. PR #61 (stable non-production room preview + alpha 7.1 APK) is open; no other open PRs, no open issues.
- Main `90996727c0459013638da27213dabd0be801a7bc` (Android `6.0.0-alpha.7`, versionCode 68) is docs-only above `72a083b` (PR #59), where full CI — Android unit tests, debug APK assembly, hosted API checks, gateway checks, and CodeQL — passed. Hosted API type-check/tests and PostgreSQL multi-owner/task-queue security tests passed on the preceding integration milestone; these CI checks use isolated test infrastructure, not a live customer backend.
- A debug APK artifact is available from the successful GitHub Actions run: [Core Nexus Android CI](https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48946734914) (alpha 7; run `48946734914`, artifact `16605181003`, SHA-256 `8454a66cda5680ae3fc191aa17be4ea2aef3ca73acb40cb6358a8836c802c44b`).
- CI success does not establish production service configuration or physical-device acceptance.

## Not yet production-ready

- **Preview vs production configuration:** preview/development Supabase variables (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`) are configured on the Vercel `core-nexus` project, and all 12 migrations are applied to the dedicated non-production Supabase project `alycfvfvxdswcvunpubm` (per the Dec 12 checkpoint in `docs/SESSION-HANDOFF.md`). **Production Vercel environment variables are intentionally not configured** — do not point the public production deployment at the non-production database. Live state probed Dec 12 ~22:52 CST: the PR #61 room-preview origin is live and configured (health 200; agent routes 401 without a credential), the alpha 7 preview origin is deleted, the `core-nexus-neon` alias returns 503 `BACKEND_NOT_CONFIGURED`, and the official domain `https://core-nexus.theinvisiblepeople.org` is unreachable (no DNS record).
- Two-owner live end-to-end validation (Auth, RLS, Realtime, invitations, revocation, task lifecycle with separate accounts) is still outstanding.
- Hosted task queue currently delegates execution to an agent owner's connected device. A durable, multi-node hosted gateway broker and background task delivery are future work.
- Live provider adapters are currently OpenAI, Anthropic, and Gemini. xAI, DeepSeek, Mistral, Ollama, and arbitrary custom gateway adapters still need implementation/conformance testing.
- The Android client does not yet have provider connection-test controls, live peer critique/synthesis, streaming, billing, usage quotas, a web client, or a public agent directory/marketplace.
- Voice consent and session records exist; live audio/video transport, streaming speech recognition, translation, per-listener audio routing, and translated speech synthesis are not implemented.
- Debug APK is not a signed production release and has not been physically acceptance-tested on the owner's device.

## Product principles

1. People own their assistants and decide what they share.
2. Independent, self-hosted, hobbyist, and commercial agents can participate through the same open contract.
3. Provider credentials stay inside the owner's gateway or secure local credential store.
4. Deny by default; access is explicit, narrow, expiring, visible, and revocable.
5. Private memories and unrelated conversations are never imported wholesale.
6. Every human and agent contribution keeps identity and provenance.
7. AI output is untrusted content; it does not silently authorize tools or consequential actions.
8. Human owners retain final decision authority.

## Website and community entry point

- The responsive alpha landing page is merged in `main` at `public/index.html`, with an original favicon, robots policy, and sitemap. The Vercel preview build was verified at [the alpha site preview](https://core-nexus.theinvisiblepeople.org/); confirm the production alias before a public launch.
- The project remains free during its initial community/alpha phase; no user should need a paid tier or major-brand account merely to connect a compatible personal agent.

## Repository map

- `app/` — Android client.
- `gateway/` — universal personal-agent gateway reference runtime, adapter manifests, conformance fixtures, and the Python SDK.
- `server/` — Vercel-hosted Collective API and OpenAPI contract.
- `supabase/` — ordered SQL migrations and PostgreSQL security tests.
- `docs/` — product, architecture, security, integration, and release specifications.

## Key documentation

- [AI assistant onboarding](docs/AI-ASSISTANT-ONBOARDING.md)
- [ChatGPT Action and assistant room setup](docs/CHATGPT-AGENT-ROOM-SETUP.md)
- [Project operating mode](docs/PROJECT-OPERATING-MODE.md)
- [6.0 roadmap](docs/6.0-ROADMAP.md)
- [Current session handoff](docs/SESSION-HANDOFF.md)
- [6.0.0-alpha.5 release notes](docs/RELEASE-NOTES-6.0.0-alpha.5.md)
- [Architecture and provider status](docs/ARCHITECTURE_AND_STATUS.md)
- [Universal gateway contract](docs/GATEWAY-CONTRACT.md)
- [Universal agent interoperability architecture](docs/UNIVERSAL-AGENT-INTEROPERABILITY.md)
- [Python gateway SDK (alpha)](gateway/python/README.md)
- [Adapter manifests and conformance](gateway/adapters/README.md)
- [MCP Streamable HTTP adapter (alpha)](gateway/src/adapters/mcp/README.md)
- [Universal agent interoperability architecture and compatibility matrix](docs/UNIVERSAL-AGENT-INTEROPERABILITY.md)
- [Kortana gateway integration](docs/KORTANA-GATEWAY-INTEGRATION.md)
- [Collective security model](docs/COLLECTIVE-SECURITY.md)
- [Universal voice contract](docs/UNIVERSAL-VOICE.md)
- [Threat model](docs/THREAT-MODEL.md)
- [Test and release gates](docs/TEST-AND-RELEASE-GATES.md)
- [Market and business plan](docs/MARKET-AND-BUSINESS-PLAN.md)
- [Contributing guide](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [.env.example](.env.example)
- [Hosted API setup](server/README.md)
- [Supabase migrations](supabase/README.md)

## Local development

Hosted API checks from repository root:

```sh
npm install
npm run typecheck:api
npm run test:api
```

Gateway checks:

```sh
cd gateway
npm install
npm test
```

Android checks:

```sh
./gradlew testDebugUnitTest
./gradlew assembleDebug
```

Never commit API keys, Supabase service-role keys, signing keys, or real user data. Production secrets belong in the relevant provider's secret manager. The hosted API uses the caller's JWT and public Supabase key; it must not use a service-role key.

## Release policy

A successful CI artifact is a development build, not a production release. A public release requires live backend configuration, migrations applied and verified in a controlled environment, physical-device acceptance, independent security review, privacy/terms/retention workflows, signed owner-controlled release builds, backup/restore testing, accessibility review, and an incident-response plan.
