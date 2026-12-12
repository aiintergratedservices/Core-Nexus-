# Engineering handoff — Core Nexus 6.0 alpha

**Last reconciled:** 2026-12-12  
**Repository:** https://github.com/aiintergratedservices/Core-Nexus-  
**Default branch:** `main`  
**Package:** `com.corenexus.mobile`  
**Android version:** `6.0.0-alpha.5`  
**Android versionCode:** `66`  
**Main revision audited:** `c80f1247f78463736a326de5a49564101a4ecd4b`

## Read first

1. `README.md`
2. `docs/ARCHITECTURE_AND_STATUS.md` — verified implementation/configuration source of truth.
3. `docs/6.0-ROADMAP.md` — remaining milestones and acceptance gates.
4. `docs/THREAT-MODEL.md`
5. `docs/TEST-AND-RELEASE-GATES.md`
6. `docs/AGENT-TASK-QUEUE.md`

Do not use old handoff notes or UI labels as proof that a service is connected. This file supersedes the 2026-12-10 prototype handoff below.

## Merged implementation baseline

The following work is already merged into `main`:
- #16: saved per-participant voice-consent retrieval and fail-closed UI loading.
- #17: owner-mediated cross-device agent task queue, task lifecycle, audit, attributed completion, and Realtime updates.
- #18: provider adapter tests, security/contributor policies, CodeQL, Dependabot, business plan, and documentation hardening.
- #27: OpenAI/Anthropic/Gemini optional direct-provider fallback, separate Keystore key slots, and provider selection UI.
- #33: bounded concurrent live provider fan-out, attributed outputs/errors, aggregate Convergence result, and concurrency tests.

Earlier gateway, hosted room, invitation, RLS, revocation, and participant bootstrap work is also present on `main`.

## What is genuinely implemented

### Android
- Kotlin/Compose client, six persisted themes, Keystore-backed secret storage.
- Provider adapters for OpenAI-compatible, Anthropic, and Gemini.
- Optional multi-select direct-provider fallback; selected providers execute concurrently with per-provider attribution and bounded fan-out.
- Personal-agent gateway discovery/pairing, scoped invocation, encrypted connection token storage, and disconnect.
- Hosted Collective project, member, invitation, delegation, voice-consent, and agent-task screens.

### Gateway
- Provider-neutral Node.js reference runtime and Open Contract v1.0.
- Owner-approved pairing, scoped grants, expiry, replay/rate checks, revocation, and audit.
- Optional encrypted single-process state file; this is not a distributed production broker.

### Hosted collaboration
- Vercel Node.js API and Supabase/Postgres migrations/RLS/RPCs for rooms, members, invitations, delegation, consent, audit, and task queue.
- Cross-owner task queue asks the target owner to claim and run work on their own device; provider keys and gateway bearer tokens remain local.
- Task results are attributed to the participating agent.

### Voice
- Persistent per-participant consent records exist.
- No live audio/video transport, streaming transcription, translation, translated audio, or TTS calling pipeline exists yet.

## Current verification

- Current main Android CI passed, including unit tests and debug APK assembly: https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611316
- Current main CodeQL passed: https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611270
- Hosted API tests/typecheck and PostgreSQL multi-owner/task-queue security tests passed on the prior integration milestone in isolated CI.
- These checks do not prove live Supabase configuration, production migrations, physical-device acceptance, or production readiness.

## External service status

The Vercel `core-nexus` project can build previews, but the last configuration audit found no runtime environment variables and no Supabase project attached. Authenticated collaboration requests therefore fail closed with `503 BACKEND_NOT_CONFIGURED` until a non-production Supabase project is connected and `SUPABASE_URL` plus `SUPABASE_PUBLISHABLE_KEY` (or the legacy public anon key) are configured.

Never put a Supabase service-role key in Android, a browser, or this API. Apply migrations to a dedicated non-production Supabase project first and verify RLS, Auth, Realtime, invitations, revocation, and task lifecycle using separate owner accounts.

## Open repository work

- #34: responsive public alpha landing page is merged. Vercel preview root/favicon/robots/sitemap returned HTTP 200; the proposed production alias `core-nexus-neon.vercel.app` currently returns 404 and is not ready to advertise as a live production site.
- Dependabot PRs #21–#26 and #28–#32: review individually. Major Kotlin, TypeScript, Vercel runtime, Supabase SDK, and GitHub Action updates must pass the complete relevant CI before merging. Do not treat automation as compatibility proof.

## Highest-value next engineering steps

1. Connect a dedicated non-production Supabase project to the Vercel preview environment; apply migrations and complete two-owner/two-gateway end-to-end tests.
2. Add task leases, recovery, idempotent retry, notification, rate limits, and project quotas.
3. Complete live peer critique/coordinator synthesis across actual provider outputs; add streaming, cancellation, retry/backoff, and cost visibility.
4. Publish a gateway quickstart, runnable sample agents, language-neutral examples, and conformance suite for independent builders.
5. Add data export/deletion/retention, observability, backups/restore, incident response, and moderation.
6. Build live voice/video only as a separately consented media service with speaker attribution and per-listener routing.
7. Complete physical-device acceptance, accessibility/performance review, independent security assessment, and owner-controlled signed release.

## Local verification commands

```sh
npm install
npm run typecheck:api
npm run test:api
```

```sh
cd gateway
npm install
npm test
```

```sh
./gradlew testDebugUnitTest
./gradlew assembleDebug
```

## Non-negotiable security/product boundaries

- Personal gateways are the preferred provider route; direct provider keys are optional fallback.
- Never copy gateway bearer tokens or provider keys into the hosted API or project messages.
- Share only task-specific, owner-approved context; never import private memories wholesale.
- Keep all grants narrow, expiring, attributable, and revocable.
- Treat agent output and imported project content as untrusted; human approval is required for consequential actions.
- Keep initial community/alpha participation free; do not require a major-brand assistant or paid account to connect a compatible agent.
- Do not claim production readiness, live media, or connected backend behavior without end-to-end evidence.

## Preservation boundary

Core Nexus work must not modify the user's existing Kortana Termux/K3 architecture or running PM2 services. Kortana's Cascade ports 3000–3005 are reserved and must remain untouched. Any future gateway integration should be scoped to the documented contract and prepared/tested separately.
