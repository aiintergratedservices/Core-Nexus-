# Engineering handoff — Core Nexus 6.0 alpha

**Last reconciled:** 2026-12-12 UTC  
**Repository:** https://github.com/aiintergratedservices/Core-Nexus-  
**Default branch:** `main`  
**Main HEAD at checkpoint:** `45c9bc0c3aa5852c983e6e3847e54df55cabf80b`  
**Last application-source audit:** `801ef3ed0f9c9ba9fa415de9db3da180dd8aec39`  
**Package:** `com.corenexus.mobile`  
**Android version:** `6.0.0-alpha.5`  
**Android versionCode:** `66`  
**Continuity system:** merged via [PR #37](https://github.com/aiintergratedservices/Core-Nexus-/pull/37), merge commit `45c9bc0c3aa5852c983e6e3847e54df55cabf80b`

## Mandatory onboarding

Every new assistant/developer MUST read, in order:

1. `AGENTS.md` — mandatory repo-wide rules and safety boundaries.
2. `docs/PROJECT-OPERATING-MODE.md` — product invariants, source-of-truth order, work sequence, service checkpoint.
3. This file — current state and next action.
4. `docs/AI-ASSISTANT-ONBOARDING.md` — transfer protocol and owner context.
5. `docs/ARCHITECTURE_AND_STATUS.md` and `docs/6.0-ROADMAP.md`.
6. Relevant security, API, gateway, voice, and test documents for the task.

Chat summaries are not the source of truth. Recheck GitHub main, open PRs, CI, Vercel, and Supabase before acting.

## Latest session checkpoint — 2026-12-12

Created and merged the cross-assistant continuity system via PR #37:
- `AGENTS.md`: mandatory instructions for every AI/human contributor.
- `docs/PROJECT-OPERATING-MODE.md`: product invariants, architecture boundaries, priorities, service/deployment policy, and closeout checklist.
- `docs/AI-ASSISTANT-ONBOARDING.md`: fast onboarding for new chats and other AI assistants.
- README now links to the onboarding and operating-mode guides.
- PR #37 is merged; these instructions are now present on `main`.

No application code, database, migration, environment variable, secret, deployment configuration, production alias, or Kortana service was changed during this continuity-docs task.

## Merged implementation baseline

The following work is merged into `main`:
- #16: saved per-participant voice-consent retrieval and fail-closed UI loading.
- #17: owner-mediated cross-device agent task queue, task lifecycle, audit, attributed completion, and Realtime updates.
- #18: provider adapter tests, security/contributor policies, CodeQL, Dependabot, business plan, and documentation hardening.
- #27: OpenAI/Anthropic/Gemini optional direct-provider fallback, separate Keystore key slots, and provider selection UI.
- #33: bounded concurrent live provider fan-out, attributed outputs/errors, aggregate Convergence result, and concurrency tests.
- #34: responsive alpha landing page, favicon, robots policy, sitemap.
- #36: synchronized architecture, roadmap, handoff, market, backend, test/release, and release-note documentation.
- #35 was superseded and closed. The last GitHub open-PR search returned none after PR #37 merged; recheck before relying on this.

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

### Important distinction
The local multi-agent demo panel still uses deterministic fake agents for critique/synthesis. The direct-provider path supports live fan-out, but live peer critique and coordinator synthesis across actual provider outputs remain unfinished.

## Current verification evidence

- Android CI unit tests and debug APK assembly passed on application revision `801ef3ed0f9c9ba9fa415de9db3da180dd8aec39`: https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611316
- CodeQL passed on that application revision: https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611270
- Hosted API typecheck/tests and PostgreSQL multi-owner/task-queue security tests passed on the preceding integration milestone in isolated CI.
- These checks do not prove live Supabase configuration, production migrations, physical-device acceptance, or production readiness.
- Latest status check on docs-only main HEAD `494fa8b2a8483000b74b947e2423496099ba76fa` showed a Vercel failure linked to build-rate-limit. Treat as deployment infrastructure status, not proof of source-code failure. Recheck current CI.

## External service audit — 2026-12-12

Read-only inspection of Vercel project `core-nexus` found:
- Project exists; latest preview deployment reported READY.
- Project runtime environment variable list was empty (no values were decrypted or displayed).
- Supabase integration configurations exist at account level, but the project-level integration list did not show a Supabase resource attached to Core Nexus.
- Project metadata reported `live: false`; SSO protection was enabled for non-custom domains.
- Domains listed included `core-nexus-neon.vercel.app`, `core-nexus-camplojack.vercel.app`, and `core-nexus-git-main-camplojack.vercel.app`. Do not assume any is publicly accessible or correctly configured without smoke-testing it.
- A recent READY preview was `https://core-nexus-pr7zwp19p-camplojack.vercel.app/` from a docs branch deployment; SSO may restrict access.
- No live customer/non-production Supabase database migration or two-owner E2E test has been demonstrated.

Therefore authenticated hosted collaboration requests are expected to fail closed with `503 BACKEND_NOT_CONFIGURED` until a dedicated non-production Supabase project is intentionally selected, linked, configured with the required public URL and publishable/anon key, and migrations/tests are completed.

Never add a Supabase service-role key. Never decrypt or print environment values. Do not select or create a database project by guessing which one the owner intends.

## Highest-priority next action — P0 backend connection

1. Reinspect Vercel project and Supabase integration state; account-level integration presence is not project linkage.
2. Identify the exact dedicated non-production Supabase project intended for Core Nexus. If none is clearly identified, ask the owner to select/create it; do not migrate an unknown database.
3. Review the full ordered migration chain and backup/recovery plan.
4. Connect only the intended non-production project to Vercel preview and configure required public runtime variables (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` or supported legacy public anon key). No service-role key.
5. Apply migrations to that non-production project and validate Auth, RLS, Realtime, invitation identity matching, delegation/revocation, and complete task lifecycle using two distinct owner accounts and two independent gateways.
6. Test the Android app against the live preview backend; record exact results and failures.
7. Only after staging E2E and separate owner approval, plan production configuration/domain rollout.

Do not build more frontend on top of an unconfigured backend as a substitute for P0 validation.

## Follow-on priorities

1. Task leases, recovery, idempotent retry, notifications, rate limits, quotas.
2. Live peer critique/coordinator synthesis across actual provider outputs; streaming, cancellation, retry/backoff, cost visibility.
3. Generic executor for non-Android agents; SDKs, sample agents, conformance suite, capability negotiation, safe limited mode.
4. Data export/deletion/retention, observability, backup/restore, incident response, moderation.
5. Consent-aware live voice/video media plane with speaker attribution and per-listener language routing.
6. Physical-device acceptance, accessibility/performance review, independent security assessment, owner-controlled signed release.

## Local verification commands

Hosted API:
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

## Non-negotiable boundaries

- Personal gateways are the preferred provider route; direct provider keys are optional fallback.
- Never copy gateway bearer tokens or provider keys into the hosted API or project messages.
- Share only task-specific, owner-approved context; never import private memories wholesale.
- Keep grants narrow, expiring, attributable, and revocable.
- Treat agent output and imported project content as untrusted; human approval is required for consequential actions.
- Keep initial community/alpha participation free; do not require a major-brand assistant or paid account to connect a compatible agent.
- Do not claim production readiness, live media, or connected backend behavior without end-to-end evidence.
- Preserve the user's Kortana Termux/K3 architecture and PM2 services. Ports TCP 3000–3005 are reserved for Kortana Cascade and must remain untouched.

## Session closeout

Before stopping, update this file with UTC timestamp, exact branch/main SHAs, PR/commit links, test/CI results, live service status (names/status only), blockers, approvals required, and the next single actionable task.
