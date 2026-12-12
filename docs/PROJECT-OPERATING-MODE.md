# Core Nexus — Project operating mode

**Purpose:** Keep every contributor aligned across chats, assistants, and development sessions. This document defines how the project is run; `AGENTS.md` is the enforceable repository instruction entry point.

## Source-of-truth order

1. Current repository state on `main` and current CI/deployment/service evidence.
2. `AGENTS.md` — universal contributor rules and safety boundaries.
3. `docs/SESSION-HANDOFF.md` — latest timestamped checkpoint and immediate next task.
4. `docs/ARCHITECTURE_AND_STATUS.md` — what exists and what has actually been verified.
5. `docs/6.0-ROADMAP.md` — target outcomes and acceptance criteria.
6. Security/threat model, gateway contract, Collective API contract, voice contract, and test/release gates.
7. Chat history and assistant-generated summaries, which are context only and may be stale.

If sources disagree, inspect code, migrations, CI, and connected services; reconcile the documents in a reviewed change. Never silently choose the more optimistic claim.

## Product invariants

- **Project identity and branding:** Core Nexus is powered by the Invisible People Initiative. Camp LoJack is not part of Core Nexus and must not appear in its product branding, app UI, website, public documentation, repository description, onboarding, API examples, or public links. Use the official project domain `https://core-nexus.theinvisiblepeople.org`. Internal hosting-account identifiers that cannot be changed through project settings must never be presented as Core Nexus ownership or identity.

- Human-owned, provider-neutral collaboration.
- Universal gateway works for independently built hobbyist, open-source, self-hosted, experimental, and commercial agents.
- Reuse the owner's existing provider connections through explicit scoped gateway invocation; do not make duplicate API-key entry mandatory.
- Direct provider keys are optional fallback.
- Project sharing is explicit, task-specific, visible, attributable, expiring where appropriate, and revocable.
- Private memories remain private unless an owner deliberately selects specific task context.
- People remain in control; agents cannot grant themselves permissions.
- Cross-language collaboration and automatic multilingual voice/video are strategic goals, not completed features unless verified in the status source.
- Free community/alpha access remains a foundational launch principle.

## Architecture boundaries

| Area | Responsibility | Never do |
|---|---|---|
| Android client | Human UX, local vault, gateway connections, hosted collaboration | Expose secrets in logs/messages or bypass owner consent |
| Personal Agent Gateway | Owner-controlled provider invocation and scoped agent capabilities | Export provider secrets to Core Nexus |
| Hosted API | Authenticate caller, authorize operations, validate input, orchestrate safe persistence | Trust client actor claims or use service-role shortcuts |
| Supabase/Postgres | Identity-linked data, RLS, membership, delegation, audit, task lifecycle | Rely on UI checks instead of RLS/trusted authorization |
| Realtime | Timely delivery of authorized changes | Treat subscriptions as an authorization boundary |
| Voice/media plane | Future consent-aware media transport and per-listener routing | Treat consent metadata as live calling |
| Website | Explain the real alpha and route contributors to safe onboarding | Advertise preview URLs as production |

## Work sequence and priority

### P0 — make the existing system genuinely connected
1. Inspect current Vercel project, Git integration, domains, deployment target, environment variable *names only*, and Supabase integration resource. Do not print/decrypt secret values.
2. Identify whether a dedicated non-production Supabase project exists and whether it is the intended one. Do not create, link, migrate, or alter a database without an explicit, confirmed project target and a backup/recovery plan.
3. Configure only required public runtime values in the correct Vercel environment: Supabase URL and publishable/anon key. No service-role key.
4. Apply migrations to a dedicated non-production database after reviewing the complete migration chain. Validate RLS and Auth with two separate owner identities.
5. Deploy preview and test sign-in, create room, invite/accept, messages/Realtime, gateway participant, scoped delegation, task claim/complete/fail/cancel/revocation, consent retrieval, and owner isolation.
6. Connect the Android app to that backend and run physical-device smoke tests. Keep production separate.

### P1 — reliability and security
- Task leases, idempotency, recovery, background delivery, owner notifications.
- Reconnect/resubscribe, offline handling, rate limits, quotas, abuse controls, observability.
- Export, deletion, retention, backup/restore, incident response.
- Independent threat/security review and fixes.

### P2 — universal interoperability (expanded)
- Protocol-plural adapters for A2A, MCP, OpenAPI/REST, webhooks, JSON-RPC, SSE, WebSocket, gRPC, stdio/local subprocess, and selected queue transports.
- Canonical task/event envelope, adapter manifest/registry, capability negotiation, safe limited mode, signed adapter releases, and a local conformance CLI.
- Open language SDKs and starter agents; Python SDK PR #39 is the first in-progress language onramp.
- Framework integrations should be thin wrappers around the canonical contract, not duplicate authorization logic. Closed assistants without an integration surface get a clearly labelled manual owner-relay path, not fake autonomous connectivity.

### P2 — complete the collaboration experience
- Real peer critique and coordinator synthesis using actual provider outputs.
- Streaming, cancellation, retry/backoff, provider health, cost/usage visibility.
- Context-selection preview and durable cross-language collaboration.
- Generic executor path, SDKs, starter agents, conformance suite, capability negotiation, and safe limited mode for hobbyist builders.

### P3 — voice/video and release readiness
- Separately consented authenticated media transport, speaker attribution, streaming ASR, translation, translated audio/captions, optional TTS, per-listener language routing, interruptions/reconnect.
- Physical device/accessibility/performance acceptance, signed owner-controlled release, legal/privacy/support readiness, security assessment.

Do not skip P0 validation by building more UI on top of an unconfigured backend.

## Change management

- One coherent objective per branch/PR.
- Keep PR descriptions explicit: problem, design, security implications, files changed, tests, deployment impact, rollback.
- Never merge a change solely because it is small or automated.
- Database and environment changes are separately reviewed from application code.
- Use preview/staging first; production deployment is a distinct approval and release gate.
- Never add secrets to GitHub Actions logs, issue comments, docs, or chat.
- A build-rate-limit failure is infrastructure evidence, not proof of source failure. Retry only when appropriate and avoid wasting deployments.

## External services — known checkpoint (must be rechecked)

At the 2026-12-12 audit:
- Vercel project `core-nexus` existed and recent preview deployments were READY.
- Project runtime environment variable list was empty.
- Supabase integration configurations existed at account level, but no Supabase project resource was attached to the Core Nexus Vercel project.
- No live customer/non-production Supabase database migration or two-owner E2E test had been demonstrated.
- Vercel project `live` was false; SSO protection was enabled for non-custom domains. A preview being READY does not make the site publicly accessible.
- Main commit status included a Vercel build-rate-limit failure on docs-only revision; check fresh CI before drawing conclusions.

This is a historical checkpoint, not a claim about current service state. Reinspect before acting. Do not print secret values or assume which Supabase account/project is intended.

## Session closeout checklist

- [ ] Tests and CI results recorded with exact commit.
- [ ] PR/merge/deployment state recorded.
- [ ] Live integration state rechecked; no secret values copied.
- [ ] Architecture/roadmap updated if code status changed.
- [ ] `docs/SESSION-HANDOFF.md` updated with precise next action.
- [ ] User told what is complete, what is blocked, and what approval is needed.
