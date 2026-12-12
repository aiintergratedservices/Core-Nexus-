# AI assistant onboarding — Core Nexus

Use this document when a new ChatGPT conversation or a different AI assistant takes over. It is designed to prevent repeated discovery, lost decisions, contradictory architecture, and unsafe changes.

## First five minutes

1. Open the repository: https://github.com/aiintergratedservices/Core-Nexus-
2. Read `AGENTS.md`.
3. Read `docs/PROJECT-OPERATING-MODE.md`.
4. Read `docs/SESSION-HANDOFF.md`.
5. Read `docs/ARCHITECTURE_AND_STATUS.md` and `docs/6.0-ROADMAP.md`.
6. Inspect current `main` SHA, open PRs, latest workflow runs, Vercel project/deployments, and Supabase project linkage. Reuse available connected GitHub/Vercel/Supabase tools where authorized. Do not expose or decrypt secrets.
7. Start from the handoff's **Next action**, verify its assumptions, then proceed. Do not restart completed work.

## Project identity

**Name:** Core Nexus 6.0  
**Repository:** https://github.com/aiintergratedservices/Core-Nexus-  
**Default branch:** `main`  
**Android package:** `com.corenexus.mobile`  
**Last documented release line:** `6.0.0-alpha.5`, versionCode 66 (recheck current source).

Core Nexus is a human-owned collaboration platform where people invite their own independently operated AI agents into shared project rooms. It must welcome hobbyist, self-hosted, open-source, experimental, and commercial agents—not just major-brand assistants.

## User's intended outcomes

- Universal Personal Agent Gateway so a user's existing assistant can securely invoke its already-configured providers without copying API keys into Core Nexus.
- Direct provider-key entry only as an optional fallback.
- Multi-person shared project rooms with personal agent representatives, explicit scoped collaboration, attribution, revocation, and human authority.
- No wholesale sharing of private memories or personal conversations.
- Real-time multilingual voice/video collaboration as a future feature with per-participant consent and translated audio/captions.
- An approachable path for independent builders and hobbyists to connect their own agents.
- Initial community/alpha participation remains free.
- A polished, dependable product the owner can market and build a career around.

## Existing user environment — preserve

The user also has a separate Kortana environment in Termux on Android, managed by PM2. It is not the Core Nexus deployment target.

- TCP ports 3000–3005 belong to Kortana's Cascade; never use them as generic development ports.
- Tailscale device `muse` is a different machine, not Kortana.
- Do not touch Kortana's Termux/K3 files, PM2 services, processes, configuration, or ports unless the user gives explicit authorization for that exact action.
- Prefer read-only inspection and isolated preparation for any future Kortana integration.

## Current baseline checkpoint (2026-12-12; revalidate)

- Main documentation baseline at commit `494fa8b2a8483000b74b947e2423496099ba76fa`; it includes the landing page and synchronized alpha docs.
- PR #34 landing page and PR #36 documentation synchronization were merged. PR #35 was superseded and closed.
- Android source includes gateway pairing, hosted Collective client, cross-owner owner-mediated task queue, saved voice consent, and optional concurrent direct-provider fan-out for OpenAI/Anthropic/Gemini.
- Local demo-agent panel still uses deterministic fake agents; it is not live cross-model critique/synthesis.
- Hosted API and Supabase migrations exist in source; CI used isolated infrastructure.
- Latest audited Vercel `core-nexus` project had no runtime env variables and no Supabase project attached. Authenticated backend requests fail closed until a non-production Supabase project is intentionally connected and configured.
- Vercel project reported `live: false`, SSO protection on non-custom domains, and recent preview deployments READY. Do not confuse a preview deployment with a public production site.
- No signed production APK or physical-device acceptance was established.
- No live voice/video media transport exists.
- Dependabot PRs #21–#26 and #28–#32 were left open for individual compatibility review. Recheck current PR state.
- Main commit's Vercel check reported build-rate-limit failure; inspect current status before retrying.
- See `docs/SESSION-HANDOFF.md` and `docs/ARCHITECTURE_AND_STATUS.md` for evidence links and detailed limitations.

## How to collaborate with the owner

- The owner wants steady execution and continuity, not repeated generic progress updates or repeated questions about facts already in the repository.
- The owner has authorized broad project development, but that does not authorize exposing secrets, modifying Kortana, migrating an unspecified database, deleting data, or making a production release.
- Be proactive: inspect, plan, implement in safe increments, test, save/commit, and update the handoff.
- Ask only for decisions that cannot safely be inferred, especially selecting the exact Supabase project, approving destructive data operations, or production release.
- State blockers plainly and distinguish code completion from live service readiness.

## Required session closeout format

Update `docs/SESSION-HANDOFF.md` and include:
1. UTC timestamp.
2. Main SHA and working branch/commit.
3. Completed work and PR/commit links.
4. Tests/CI with exact results and links.
5. Vercel/Supabase linkage and runtime configuration status (names/status only; no values).
6. Known gaps and risks.
7. User approval/decision required, if any.
8. One highest-priority next action with exact file/service/test targets.
9. Follow-on sequence.

If an assistant cannot write to the repository, it must return a complete proposed handoff update in its final response for the next assistant to commit. Never leave only "continue where you left off."
