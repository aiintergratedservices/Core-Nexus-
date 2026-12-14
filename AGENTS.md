# Core Nexus — AI and contributor operating contract

This file is the mandatory entry point for every human or AI contributor (ChatGPT, Claude, Gemini, Codex, local agents, and human developers). Follow it before changing code. If instructions conflict, security and data-preservation rules win; explain the conflict instead of silently overriding them.

## 1. Start here on every session

1. Read this file.
2. Read `docs/PROJECT-OPERATING-MODE.md`.
3. Read `docs/SESSION-HANDOFF.md` for the latest checkpoint and next action.
4. Read `docs/ARCHITECTURE_AND_STATUS.md` for implementation and verification truth.
5. Read `docs/6.0-ROADMAP.md` and the relevant threat/security/test documents.
6. Inspect the current `main` SHA, open PRs, recent commits, and CI/deployment state. Notes are a checkpoint, not a substitute for live inspection.
7. Check the exact files and tests relevant to the task before editing.

Do not make the user repeat project requirements already documented here.

## 2. Product north star

Build Core Nexus as a human-owned, provider-neutral collaboration network for people and their personal agents. Welcome hobbyist, self-hosted, open-source, experimental, and commercial agents through one documented universal gateway contract. Do not privilege major brands.

- Personal agent/gateway is the preferred provider route; reuse the owner's already configured providers through narrowly scoped authenticated invocation. Never request or copy provider keys unnecessarily.
- Direct provider-key setup is optional fallback, not a requirement.
- People own their agents, identity, credentials, memory, and decisions.
- Cross-owner project collaboration requires explicit, visible, task-scoped, revocable permission and attribution.
- Never synchronize private memories or unrelated conversations wholesale.
- AI output and imported content are untrusted; consequential actions require human approval.
- Human owners retain final decision authority.
- Initial community/alpha participation stays free; do not paywall basic participation or connecting a compatible personal agent.
- Multilingual voice/video is a product goal, but consent records are not a functioning media service. Do not claim live media until it exists and passes end-to-end tests.

## 3. Non-negotiable security and preservation rules

- **Project identity and branding:** Core Nexus is powered by the Invisible People Initiative. Camp LoJack is not part of Core Nexus and must not appear in its product branding, app UI, website, public documentation, repository description, onboarding, API examples, or public links. Use the official project domain `https://core-nexus.theinvisiblepeople.org`. Internal hosting-account identifiers that cannot be changed through project settings must never be presented as Core Nexus ownership or identity.

- Never place provider secrets, gateway bearer tokens, database credentials, JWT signing secrets, or personal data in source, logs, prompts, room messages, commits, or client-visible configuration.
- Hosted API auth is Core Nexus email+password (Argon2id) with short-lived JWT access tokens and rotating refresh tokens, backed by Neon Postgres (Supabase was removed in PR #71, cut over 2026-12-14). The API must verify the caller's JWT and enforce authorization in the API layer; never introduce a database superuser/service credential as a shortcut, and never reintroduce email-code sign-in with a provider send cap.
- Enforce owner identity, project membership, purpose/action scope, expiry, revocation, API-layer authorization checks (the ported RPC predicates), replay/rate bounds, attribution, and audit at the trusted boundary.
- Fail closed on authorization, consent, identity, or configuration uncertainty.
- Do not trust client-supplied actor identities or agent output as authorization.
- Do not remove security checks or weaken tests to make a build pass.
- **Kortana preservation boundary:** never modify, move, restart, reinstall, reconfigure, or otherwise touch the user's existing Termux/K3 architecture or PM2 services without explicit authorization for that specific change. Ports TCP 3000–3005 are reserved for Kortana Cascade and must remain untouched. The Tailscale device named `muse` is a separate machine, not Kortana.
- Core Nexus work must remain isolated from Kortana runtime work unless the user explicitly authorizes a separately scoped integration.

## 4. Engineering workflow

- Work from the latest `main`; never assume a stale branch or old chat summary is current.
- Inspect before editing. Prefer small, coherent, reviewable changes.
- Keep Android, gateway, hosted API, database migrations, website, and docs consistent.
- For each meaningful section: implement → add/update tests → run the narrow tests → run broader relevant checks → inspect diff → commit/PR → record evidence and remaining risks.
- Do not mark work complete because code compiles or a preview deploys.
- Database changes require forward migration, RLS review, multi-owner tests, and documented rollback/recovery considerations.
- Provider work requires credential redaction, bounded inputs/outputs, timeout/cancellation, provider attribution, partial-failure tests, and no secret leakage.
- Keep compatibility with hobbyist/self-hosted agents; capability negotiation and safe limited mode are preferred over brand-specific assumptions.
- Do not blindly merge Dependabot updates. Major version changes require compatibility review and relevant CI.
- Never claim a deployment is production or public-ready without verifying its target, domain, runtime configuration, and smoke tests.
- Avoid broad refactors while fixing a focused blocker.

## 5. Verification and status language

Report separately:
1. Implemented in source.
2. Covered by automated tests.
3. Passed CI on an exact commit.
4. Connected to a live external service.
5. Verified end-to-end with distinct real owner identities/devices.
6. Physically tested/release signed.

These are different evidence levels. State exact commit SHA and CI links. Never infer live Supabase, provider, media, or production readiness from isolated CI or a Vercel preview.

## 6. Handoff discipline — mandatory

At the end of every work session, update `docs/SESSION-HANDOFF.md` in the same PR or a dedicated documentation PR. Include:
- UTC timestamp and exact `main`/working commit SHA.
- What changed and links to merged/open PRs.
- Commands/tests run and exact outcomes/CI links.
- Current Vercel/Supabase integration and environment status (never values/secrets).
- Open blockers, risks, and what was deliberately not changed.
- The single highest-priority next action, then ordered follow-ons.
- Any user decision/approval still required.
- Files/areas a successor must inspect before changing.

Also update architecture/roadmap/release docs when implementation status changes. Never overwrite useful history with a vague "continue development" note.

## 7. Definition of done

A task is done only when its acceptance criteria are explicit, code and tests agree, relevant CI passes on the resulting commit, security boundaries are preserved, docs/handoff are updated, and remaining limitations are stated. Live-service tasks additionally require live integration evidence. Production release additionally requires the release gates in `docs/TEST-AND-RELEASE-GATES.md`.

If context or tokens are running low, stop at a safe checkpoint, save the work, update the handoff, and leave a precise next action. Never continue destructively just to avoid stopping.
