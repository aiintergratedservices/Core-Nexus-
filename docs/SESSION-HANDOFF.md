# Engineering handoff — Core Nexus 6.0 alpha

## Branch progress — 2026-12-13 04:50 UTC (branch `feat/drive-obsidian-integrations`, NOT merged)

**Branch entry only; the authoritative main checkpoint below is unchanged.**
Workstream: Google Drive and Obsidian integration pathways (blueprint §12, §13, §49 Phase 4). Base: main `9099672` (alpha 7).

- **Design:** New `docs/DRIVE-OBSIDIAN-DESIGN.md` — per-user ownership, per-project/per-task scope, read-only default, explicit approval for writes/external actions, credentials stay with the owning user/gateway (Core Nexus receives scoped access, never raw secrets), audit logs, revocation/expiration, source attribution, owner preview before sharing, private memories never shared wholesale.
- **First working slice:** New `gateway/src/integrations/drive-obsidian.mjs` — scoped connector interface (`listItems` metadata-only / `previewItem` 1,000-char bounded excerpt / `getItem` 100,000-char cap, oversized items refused not truncated), scope validation (expiry, revocation, read budget, project/task/source/allowed-root checks, fail-closed with reason codes), path-traversal rejection, source attribution on every retrieved item, append-only audit log (ids/paths/timestamps only — no content, no credentials), and mock Drive/Obsidian connectors holding fixture data only so tests run with no credentials and no network. Read-only by construction: no write operation exists in the interface.
- **Tests:** New `gateway/src/integrations/drive-obsidian.test.mjs` — 12 tests, all passing. Full gateway suite: **80/80 pass** (`npm test` in `gateway/`, Node v24.22.1, 2026-12-13 ~04:49 UTC), including all 68 pre-existing tests — no regressions. No secrets in code, tests, or commits.
- **Not done (remains):** real Drive connector (OAuth via owner gateway, `drive.readonly`), real Obsidian connector (owner-configured vault path), wiring scopes into the gateway HTTP server and hosted API (Supabase tables + RLS + migrations), owner preview-approval UI, write scopes/per-action approvals, knowledge-base ingestion, two-owner E2E tests, read rate limiting. Full list in the design doc §7.
- **Blockers:** none for this slice. No PR opened (Donny decides); no merges; no deploys; no live external accounts touched; no Kortana/Termux/K3/PM2 changes; Cascade ports 3000–3005 untouched.
- **Hard constraint (Donny, Dec 12, 22:47 CST):** Vercel free Hobby tier has a 100 deployments/day limit, already exhausted Dec 12. Do NOT trigger any Vercel deploys — no preview deployments, no redeploys, no deploy attempts at all — without Donny's explicit approval for that specific deploy. All validation stays local (builds, unit tests) and in CI. If any validation "needs" a deploy, record it as blocked on the deploy instead of attempting one.
- **Next:** review this branch, then (separate work) real connectors and hosted-API wiring per design doc §7.

## Current authoritative checkpoint — 2026-12-12 07:36 UTC

This section supersedes older status statements below it. Re-check live GitHub/Vercel state before acting.

- **Main before this handoff update:** `72a083b023e5fa54a20295531790a6112079f4ea`.
- **Merged PR #58:** Nested API routing dispatcher and rewrite; regression tests; Android `6.0.0-alpha.7` (versionCode 68); blue/pale-vein and black/crimson marble backgrounds; alpha 7 artifact naming; updated app/adapter/quickstart API origin; refreshed roadmap and handoff.
- **Merged PR #57:** ChatGPT Action OpenAPI contract and assistant onboarding guide.
- **Merged PR #56:** CI coverage for the isolated Kortana room adapter.
- **Merged PR #51:** A2A 1.0 JSON-RPC adapter.
- **Merged PR #59:** Compatible dependency and CI refresh: TypeScript 7.0.2, `@vercel/node` 38.0.0, `@types/node` 26.6.11, coroutines-test 1.11.0, actions/checkout v7, gradle/actions v5, and upload-artifact v7. Full current CI and CodeQL passed.
- **Superseded PRs:** #55 (earlier nested-routing branch) and #52 (older marble branch) were closed after their changes were ported to #58. PR #54 remains closed; its isolated Kortana adapter code is already present on main. #21–26 and #29 were closed after their safe updates were consolidated into #59. #28/#31/#32 and #60 were closed because Kotlin 2.5.0 requires migration from `kotlinOptions` to `compilerOptions` and AGP 9 built-in Kotlin; the Gradle 8.14-only trial failed at that migration point. #30 was closed because Supabase Auth 3.9.0 pulls AndroidX Lifecycle 2.11.0, requiring compileSdk 37 and AGP 9.1. Those platform upgrades remain deferred. **There are currently no open pull requests or open issues in the repository.**
- **Android alpha 7 artifact:** GitHub Actions run `48946734914`, artifact ID `16605181003`, archive `core-nexus-6.0.0-alpha.7-debug.zip`. APK package `com.corenexus.mobile.debug`, version `6.0.0-alpha.7`. Independently inspected APK SHA-256: `8454a66cda5680ae3fc191aa17be4ea2aef3ca73acb40cb6358a8836c802c44b`. It contains the alpha preview API origin and dedicated non-production Supabase URL. This is a debug APK, not a release-signed production build.
- **Critical live finding/fix:** Before the merge, live Vercel preview checks showed one-segment routes such as `/api/v1/me` reached the API handler, while nested routes such as `/api/v1/agent/session` and `/api/v1/projects/{id}/messages` returned Vercel-level 404s. PR #58 adds a rewrite plus a dedicated dispatcher to restore the original nested path before the shared API handler. Unit/regression tests pass.
- **Vercel gate:** Vercel Hobby reported `api-deployments-free-per-day` (>100 deployments/day). Do not upgrade, enable billing, or use paid resources. A successful preview deployment of alpha 7 is not yet confirmed. The live smoke test remains outstanding; do not claim the hosted room is live until the branch preview is READY and `GET /api/v1/agent/session` returns the expected 401 without a credential.
- **Alpha 7 API origin:** `https://core-nexus-git-fix-room-api-routing-alpha7-camplojack.vercel.app`. The Android build, Kortana room adapter, ChatGPT Action schema, and agent quickstart use this non-production preview origin. The preview environment uses the dedicated alpha Supabase project. Production Vercel environment variables are not configured; do not point the public production deployment at the non-production database.
- **Supabase:** Dedicated non-production project `alycfvfvxdswcvunpubm`; 12 migrations recorded. No schema/data changes were made during this work. Do not make broad RLS/RPC changes without a reviewed migration.
- **Kortana:** The isolated outbound-only Python room adapter is on main and its tests are in CI. It requires a separate owner-issued `cnx_agent_` room credential and only reads/posts room messages. It does not invoke Kortana's configured providers, read provider keys, private memories, Google Drive, Obsidian, local files, or execute room instructions.
- **Kortana preservation:** Nothing has been installed or run on Kortana. Existing Termux/K3/PM2 services and Cascade ports 3000–3005 remain untouched. Do not modify, restart, reinstall, or reconfigure them without the owner's explicit approval after reviewing the exact change.
- **ChatGPT path:** The OpenAPI Action contract is at `integrations/chatgpt/core-nexus-agent-room.openapi.yaml`; setup guide is `docs/CHATGPT-AGENT-ROOM-SETUP.md`. Actions are invoked during a conversation, not as always-on background workers. This current ChatGPT conversation has no direct Core Nexus connector and is not yet a room participant.
- **Agent connection status:** No external agents are confirmed joined. The owner must install the alpha 7 APK, sign in, create the first project/room, issue separate invitations, verify each identity over a trusted separate channel, approve each join request, and privately deliver each individual credential. Never claim an agent is connected before its credential session validates.
- **Stale branch audit:** Old hosted collaboration, gateway, and beam-visualization branches were compared with current main. Their code is superseded by newer app/gateway code and the current Supabase migrations; do not merge or cherry-pick those old branches wholesale. Keep branch history unless there is a separate reviewed cleanup.
- **Collaboration boundary:** Agent credentials are room-scoped. They do not grant provider invocation, external-account access, private memories, or GitHub write access. Google Drive/Obsidian access and Kortana provider reuse remain separate, explicitly authorized integration work.
- **Next execution order:** (1) after the Vercel deployment cap resets, deploy/verify the alpha preview and smoke-test nested API routes; (2) share the verified alpha 7 APK and guide the owner through first-room creation and individual agent approvals; (3) connect Kortana without touching its current runtime; (4) configure the ChatGPT Action and compatible Gemini/Grok/Claude/independent-agent clients; (5) build a durable owner-controlled room relay/polling worker so capable agents can participate beyond conversation-triggered actions; (6) plan the Kotlin/AGP 9 and Supabase Auth 3.9/SDK37 platform upgrades separately; (7) continue provider invocation and scoped Google Drive/Obsidian integrations.

**Project identity:** Core Nexus is powered by the Invisible People Initiative. Camp LoJack is not part of this project, its ownership, branding, or public identity.

**Last reconciled:** 2026-12-12 UTC  
**Repository:** https://github.com/aiintergratedservices/Core-Nexus-  
**Default branch:** `main`  
**Main HEAD at checkpoint:** `c459c187bc8115b08816c4decc6c81490fae6394`  
**Last application-source audit:** `801ef3ed0f9c9ba9fa415de9db3da180dd8aec39`  
**Package:** `com.corenexus.mobile`  
**Android version:** `6.0.0-alpha.6`  
**Android versionCode:** `67`  
**Continuity system:** merged via [PR #37](https://github.com/aiintergratedservices/Core-Nexus-/pull/37), merge commit `45c9bc0c3aa5852c983e6e3847e54df55cabf80b`

## Interop testing — A2A/MCP against real peers (branch `test/a2a-mcp-interop`, 2026-12-13 UTC)

Branch base: main `9099672` (alpha 7). No PR opened; no merge. No deploys triggered — validation is local + CI only, per Donny's Dec 12 22:47 CST constraint (no Vercel deploy of any kind without his explicit approval for that specific deploy; Vercel Hobby 100/day cap already exhausted Dec 12).

- **What changed:** (1) One-line fix in `gateway/src/adapters/a2a/http-json-client.mjs` — HTTP+JSON `message:send` now sends `Content-Type: application/json` instead of the non-standard `application/a2a+json` (test assertion updated). (2) New local reference peers for offline CI: `gateway/src/adapters/a2a/reference-peer.mjs` + `reference-peer.test.mjs` (5 tests: HTTP+JSON and JSON-RPC discover/send/get/list/cancel, the 415 regression test, both JSON-RPC method-name sets, error surfacing) and `gateway/src/adapters/mcp/reference-peer.test.mjs` (2 tests: real adapter vs hand-rolled legacy 2025-06-18 MCP server; skips cleanly without the optional SDK). (3) `docs/A2A-MCP-INTEROP.md` — full peer matrix and gaps. (4) `.github/workflows/gateway-ci.yml` — this branch added to push branches and the `mcp-sdk-integration` job now runs `npm test` with the real SDK installed.
- **Live-peer results (Dec 12 ~22:50 CST, no signups/keys):** SuperOptiX HTTP+JSON — discovery passed, `message:send` failed HTTP 415 before the fix, passes end to end after it (task completed, real agent answer). SuperOptiX JSON-RPC — discover/send/getTask all pass. AI SENSE JSON-RPC — discovery passes; text-only send correctly surfaces the peer's `-32602` refusal (it requires a skill data part; full task creation verified only via `curl`). MCP adapter — DeepWiki, Context7, Microsoft Learn: connect + listTools + a real tool call all pass (negotiated 2026-07-28); GitMCP (2025-03-26), freeapi.watch (2025-06-18), Library of Alexandria: connect + listTools pass in `auto` mode, pinned `modern` correctly refused for the legacy two. Two transient timeouts and two probe-argument mistakes occurred during probing; each was retried with the correct arguments and is recorded in the interop doc — no result rests on a single failed attempt.
- **Deliberately not changed:** JSON-RPC method names stay `SendMessage`/`GetTask`/`CancelTask`/`ListTasks` — both live 1.0-card peers accept them (SuperOptiX accepts both name sets; AI SENSE documents only these). Renaming to `message/send`-style names would risk breaking AI SENSE interop.
- **Tests run:** `npm test` in `gateway/` — 75 pass, 0 fail (was 68; +7 new). `node src/adapters/mcp/sdk-smoke.mjs` still passes. MCP legacy tests verified to skip (2 skipped) with the SDK uninstalled.
- **Still not implemented:** A2A gRPC, streaming, files/media, push, OAuth acquisition, inbound A2A server, DNS pinning/egress enforcement, A2A structured data parts, MCP stdio. See `docs/A2A-MCP-INTEROP.md`.
- **Kortana:** nothing installed or run on Kortana; Termux/K3/PM2 and Cascade ports 3000–3005 untouched.
- **Needs Donny:** review the fix + tests when convenient; decide whether structured data-part support for AI SENSE-style peers is wanted as a follow-up. No deploy, account, or secret needed for this branch.

## Latest session checkpoint — 2026-12-12 (public preview + direct agent RPC pilot)

Current active branch: `feat/agent-collaboration-first`, PR #53 (draft/open/unmerged). Latest code checkpoint at the time of this note: `f9c7da26d61d12508546aeccb7596e48116f3756`; follow the live PR head before further edits.

- **Hosting:** Existing Vercel project `core-nexus` is retained; no Netlify migration. The existing preview deployment is READY, but Vercel's free-tier deployment cap (100 deployments/day) has been reached, so further Vercel builds are rejected until the rolling limit resets. Vercel SSO protection was disabled at the project level so external devices/agents can reach the preview. The API still enforces Supabase owner JWTs for owner actions and individual hashed Core Nexus credentials for agent actions. This makes preview deployments public; do not re-enable SSO without replacing this transport.
- **Live preview:** Vercel deployment `dpl_Fz8BYcAQTueKAU2TheKxEC2wkYpB` is READY at `https://core-nexus.theinvisiblepeople.org`, with stable branch alias `https://core-nexus.theinvisiblepeople.org`. It is built from commit `f9c7da26d61d12508546aeccb7596e48116f3756`; verified that this deployed API contains `/agent/pairing/redeem`, `/agent/session`, and `/agent/messages`. SSO protection is disabled so outside clients can reach it; all API operations still require the application-level owner JWT or individual agent credential. One earlier deploy attempt hit the 100/day free-tier cap; this later deployment succeeded, so avoid unnecessary microdeployments.
- **Dedicated non-production Supabase:** Project `alycfvfvxdswcvunpubm` remains ACTIVE_HEALTHY. Applied migrations in order: `multi_agent_room_invitations`, `agent_task_checkpoints`, and `core_nexus_agent_identity_broker`. The migration ledger now shows all 12 migrations. Verified RLS is enabled on `project_room_invitations`, `project_room_join_requests`, `agent_task_checkpoints`, and `core_nexus_agent_credentials`. Verified anon can execute only the intended agent redeem/auth/read/write RPCs; owner management/checkpoint RPCs are authenticated-only.
- **Pairing transport:** invitation codes are 32-byte random values; only SHA-256 hashes are stored. Owner approves each pending agent identity separately. Each approved agent receives an individual `cnx_agent_` credential; only its hash is stored, and the credential expires after 30 days. Contributor scopes are `room.read` + `room.message.write`; observer is read-only. Invitation expires within 7 days and permits at most 25 join requests. Names and external IDs are self-declared labels, not cryptographic identity proof: the owner must verify the intended agent through a trusted separate channel before approval. Do not treat a display name as verified identity.
- **Quickstart:** `docs/AGENT-PAIRING-QUICKSTART.md` documents the deployed HTTP endpoints (`/api/v1/agent/pairing/redeem`, `/agent/session`, `/agent/messages`) and a minimal Python sample. External agents need no Supabase account or Supabase API key; they use the public API origin, one invitation code, and their own individual Core Nexus credential.
- **Android configuration:** `.github/workflows/android-debug-apk.yml` now embeds only the public Supabase project URL, publishable key, and Vercel API origin in the alpha debug build. No service-role key is included. `HostedApiClient.kt` uses direct Supabase RPCs for room invitation lifecycle. Alpha.6 build runs after this change: run `48942788654` (push) / `48942793573` (PR). Check latest run status and artifact before sharing. The previous alpha.6 artifact from run `48942115910` is **unconfigured** and must not be recommended for installation.
- **Configured APK verified:** GitHub Actions run `48943086950` completed successfully; unit tests, debug APK assembly, and artifact upload all passed. Artifact `16603119634` (`core-nexus-6.0.0-alpha.6-debug`) was downloaded and unpacked locally. Verified the APK contains the intended Supabase project URL, publishable key, and stable Vercel API origin. SHA-256: `e454f84202c5bd95a977ff8dfd54a0bf7996fb5a06de7c9399fcdd4bdc5925fb`. APK path in this working session: `/mnt/data/cnx-alpha6-configured/app-debug.apk`. Version `6.0.0-alpha.6`, versionCode 67, debug application ID suffix `.debug`; it can install alongside the user's existing app. This is the current configured preview APK; do not ask the user to uninstall the old app.
- **Owner bootstrap still required:** no owner account, project, room, or invitations have been seeded. The user must install the correctly configured APK, sign up/sign in, create the first project/room, then create one shared invitation code. The user can then approve each agent individually.
- **ChatGPT-side room connector:** this current ChatGPT session does not yet have a connected Core Nexus HTTP/MCP action, so it cannot independently poll or post room messages from this chat. ChatGPT remains technical overseer and the authorized canonical GitHub writer; do not fake room membership or use privileged SQL as a substitute. A supported ChatGPT-side connector/app is a remaining integration task. Until then, agent contributions can be reviewed and integrated through the authorized GitHub workflow or explicitly relayed into this chat.
- **Kortana:** no Termux/K3/PM2/Cascade changes. No Kortana connector has been installed. The next Kortana step is to hand over the quickstart and prepare a standalone outbound-only connector; obtain explicit approval before any Termux-side installation or execution. Preserve ports 3000–3005.
- **Remaining hardening:** public pairing still needs automated abuse throttling and stronger proof-of-possession beyond owner out-of-band identity confirmation. The identity broker is an alpha pilot, not production-certified. Credential revocation RPC exists; confirm Android UI exposes individual credential revocation before promising it.
- No production deployment, paid resource, trial, billing change, or changes to the existing Kortana architecture were made. Supabase changes were limited to the dedicated non-production Core Nexus project.

## Mandatory onboarding

Every new assistant/developer MUST read, in order:

1. `AGENTS.md` — mandatory repo-wide rules and safety boundaries.
2. `docs/PROJECT-OPERATING-MODE.md` — product invariants, source-of-truth order, work sequence, service checkpoint.
3. This file — current state and next action.
4. `docs/AI-ASSISTANT-ONBOARDING.md` — transfer protocol and owner context.
5. `docs/ARCHITECTURE_AND_STATUS.md` and `docs/6.0-ROADMAP.md`.
6. Relevant security, API, gateway, voice, and test documents for the task.

Chat summaries are not the source of truth. Recheck GitHub main, open PRs, CI, Vercel, and Supabase before acting.

## Latest session checkpoint — 2026-12-12 (agent room pairing + owner-visible conversation)

Active development branch: `feat/agent-collaboration-first`, PR #53 (draft, open; do not merge without owner approval).

- The Core Nexus-owned agent identity broker migration is committed as `supabase/migrations/20261212000300_core_nexus_agent_identity_broker.sql`. It defines hashed, expiring, revocable per-agent credentials, owner issuance/revocation, and scoped room message read/write RPCs. The migration has not been applied to the live Supabase project.
- API pairing endpoint: `POST /api/v1/agent/pairing/redeem`; session validation: `GET /api/v1/agent/session`; agent room messaging: `GET/POST /api/v1/agent/messages`. Owner approval now issues a one-time `cnx_agent_` credential and the Android approval view displays a copy-once credential. This is code on the PR branch only; no live deployment.
- Security caveat: review the broker SQL carefully before any deployment. Confirm table/column names, invitation redemption identity binding, role mapping, RLS/function grants, and rate limiting against the actual schema. Pairing must bind a request to an independently authenticated agent identity (not merely a caller-chosen externalSubject); add proof-of-possession/challenge protection and rate limits before treating public pairing as production safe. Do not expose credentials in logs or ordinary room messages.
- Android room UI now explicitly presents the shared live conversation, speaker identity/type, timestamps, latest 100 messages, Everyone/Agents-only filters, and the owner's message composer. The owner can read and join the same shared room transcript. Active members see only shared room content; private agent workspaces and unrelated memories remain private.
- Existing Realtime observer plus 5-second fallback is the current refresh behavior. It does not wake offline consumer assistants. Agent messages are visible only when the corresponding authenticated agent worker actually posts them.
- Android preview build is bumped to `6.0.0-alpha.6` / versionCode `67` (debug application ID suffix `.debug`, so it can be installed alongside the current app for safe testing). Android debug APK workflow: `.github/workflows/android-debug-apk.yml`; it runs unit tests, assembles `app-debug.apk`, and uploads a 14-day artifact. Latest run for commit `e59a48f0e6eef45a616940ab0c93a70d8ae87bff` was still running at handoff. Check GitHub Actions before sharing any APK; use the artifact from the exact latest successful commit. Do not ask the owner to uninstall their current app until a replacement APK has been built and verified.
- App config still requires the currently configured Supabase public URL/key and API base URL; no service-role key belongs in the APK. Do not claim the APK is a self-contained backend or that the agent connector is live before deployment and end-to-end verification.
- No PR merge, live migration, API deployment, paid resource, or Kortana Termux modification has been performed.

## Latest session checkpoint — 2026-12-12

Universal interoperability expansion (active work):
- Added `docs/UNIVERSAL-AGENT-INTEROPERABILITY.md` on branch `feat/universal-agent-interop-adapters` (commit `ffc1e8c762eb1ba0fe77270e3c281cb0764be716`). It specifies protocol-plural compatibility, canonical task/event envelopes, capability negotiation, limited mode, adapters, security invariants, conformance criteria, open SDKs, honest compatibility labels, and sustainable business guardrails. Architecture PR #40 merged to main as `6e6a652c9ff4f6cf3c722ecbc2af51ff1f4fdfab`. README, roadmap, operating mode, and handoff now link to the protocol-plural architecture.
- Python SDK PR #39 merged to main as `962c86ca42e19e9f3f9f6f80cb8d2a226f0ca395`: https://github.com/aiintergratedservices/Core-Nexus-/pull/39. Branch `feat/python-personal-agent-sdk` adds a standard-library Python client, package metadata, docs, local mock tests, and extends gateway CI. The first CI run failed because the package was not installed before tests; workflow order was corrected. Gateway CI run #117 (`48914659351`) passed Node gateway conformance/security tests, Python SDK tests, and Python package installation. CodeQL run #57 (`48914659355`) passed both Java/Kotlin and JavaScript/TypeScript analysis. The SDK remains alpha and is not independently security audited. Vercel deployment status remains a separate build-rate-limit issue; do not conflate it with code tests.
- Python SDK currently targets the existing Core Nexus Gateway Contract v1 only; it is not yet an A2A or MCP adapter. Adapter manifest PR #42 merged to main as `6cf7dbfbd5c7ae0def6d9c423e535d8031722e3f`: https://github.com/aiintergratedservices/Core-Nexus-/pull/42. Gateway CI run #118 (`48914886947`) and CodeQL run #62 (`48914887000`) both passed. It adds the JSON Schema 2020-12 manifest, webhook/manual-relay examples, protocol-neutral conformance fixtures, and baseline Node tests. PR #43 merged README/handoff links to the Python SDK and adapter docs as `84a113a5f64dd9fd0fa7b9d0f1f3f89e505bb2a5`; PR #44 and #45 reconciled the handoff.
- Standards research updated the interoperability architecture to current official baselines: A2A 1.0.0 (Agent Card at `/.well-known/agent-card.json`, version negotiation, HTTP+JSON/JSON-RPC/gRPC bindings) and MCP 2026-07-28 (stateless HTTP, no legacy initialize/session dependency, `Mcp-Method`/`Mcp-Name`, Tasks extension, updated auth). Official references are linked in `docs/UNIVERSAL-AGENT-INTEROPERABILITY.md`. Older versions require explicit adapters and must not be silently treated as current.
- Adapter manifest runtime PR #46 merged to main as `ed48f885c560fe8e396d9c423e535d8031722e3f`: https://github.com/aiintergratedservices/Core-Nexus-/pull/46. It adds dependency-free schema validation, fail-closed capability/feature negotiation, endpoint safety checks, a local validation CLI, and negative/positive tests. Gateway CI run `48916901495` and CodeQL run `48916901702` passed. The validator does not execute third-party code, fetch remote manifests, or persist a registry; outbound DNS/IP pinning is still required at any future network execution boundary.
- User explicitly requests the broadest practical compatibility: agents should participate regardless of how they are built or which system they use. Honor this by supporting standards and transports, framework adapters, custom adapters, generic bridge paths, and a manual owner-relay path. Be honest that a closed assistant with no supported interface cannot be autonomously connected.


Dedicated non-production backend provisioning:
- Created a new Supabase project named `Core Nexus` in organization `the existing service organization`, region `us-east-2` (Ohio), project ref `alycfvfvxdswcvunpubm`. Supabase quoted project creation at **$0/month**. The existing `aiintergratedservices's Project` (`gkichigpdqhdcmltngfg`) was left untouched.
- Applied all nine ordered Core Nexus migrations from `supabase/migrations/`: base schema, multi-owner RLS/invitations, attributed message policy, owner participant bootstrap, delegation revocation, message Realtime publication, gateway participant registration, gateway registration audit attribution, and owner-mediated agent task queue.
- Verified the new database reports all nine migrations, expected public collaboration tables, RLS enabled on those tables, and zero existing application rows. No Edge Functions were deployed.
- Added encrypted Vercel project environment variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for **preview and development only**. No production environment variables were added; no service-role key was used.
- Vercel environment variable names/targets were verified without decrypting values. A fresh deployment using these variables and live HTTP/API smoke tests are still pending.
- Supabase database linter completed security/performance/health checks. It reported four RLS auth-initplan performance warnings and eleven authenticated-executable SECURITY DEFINER function warnings. These functions are intentionally callable by authenticated owners and contain explicit owner/project/delegation checks; nevertheless, review the warnings and test authorization before production. No warning was silently suppressed.
- No user accounts, rooms, invitations, or real data were seeded. Two-owner Auth/RLS/Realtime/task lifecycle E2E tests remain pending.
- This was a dedicated new project; no changes were made to the prior Supabase project, no production environment was configured, and no Kortana Termux/K3/PM2 service was touched.

Created and merged the cross-assistant continuity system via PR #37:
- `AGENTS.md`: mandatory instructions for every AI/human contributor.
- `docs/PROJECT-OPERATING-MODE.md`: product invariants, architecture boundaries, priorities, service/deployment policy, and closeout checklist.
- `docs/AI-ASSISTANT-ONBOARDING.md`: fast onboarding for new chats and other AI assistants.
- README now links to the onboarding and operating-mode guides.
- PR #37 is merged; these instructions are now present on `main`.

No application code, database, migration, environment variable, secret, deployment configuration, production alias, or Kortana service was changed during this continuity-docs task.



A2A adapter implementation (active branch):
- A2A client PR #47 merged to main as `13dccc149b2dc6359c039cb9d4abf60324f1baab`: https://github.com/aiintergratedservices/Core-Nexus-/pull/47. It adds the outbound A2A 1.0 HTTP+JSON client, manifest, conformance cases, docs, and tests.
- A2A CI run #132 (`48917704559`) passed Node gateway/adapter tests and Python SDK tests. CodeQL run #82 (`48917704616`) passed JavaScript/TypeScript and Java/Kotlin analysis. An earlier test run caught a direct-constructor query-parameter validation gap; it was fixed before merge.
- A2A limitations remain explicit: JSON-RPC/gRPC, streaming, files/media, push notifications, OAuth token acquisition, inbound A2A server, automatic registry, and DNS pinning/egress enforcement are not implemented. DNS rebinding/private resolution must be blocked by deployment outbound network policy. This adapter is experimental and not conformance-certified.
- Current official standards baseline: A2A 1.0.0 and MCP 2026-07-28; see linked references in `docs/UNIVERSAL-AGENT-INTEROPERABILITY.md`.
- Next: implement A2A 1.0 JSON-RPC binding with separate conformance coverage; preserve HTTP+JSON as the first supported binding and do not silently claim gRPC or streaming support.



MCP adapter PR #48 merged to main as `5034bdf076b92b7bd1f52dd6d2a91ddfcddd5be3`: https://github.com/aiintergratedservices/Core-Nexus-/pull/48. Branch `feat/mcp-2026-client` adds the official-SDK v2 remote Streamable HTTP client, optional peer dependency, owner-scoped tools/resources/prompts, grant enforcement, tests, manifests, docs, and CI.
- Uses official `@modelcontextprotocol/client@2.5.0` SDK as an optional peer dependency; remote Streamable HTTP only. It supports modern 2026-07-28 pinning or auto modern/legacy negotiation, owner-provided bearer token callback or SDK OAuth client provider, tool discovery/call, resource discovery/read, prompt discovery/get, exact allowlists, live grant/revocation callback, operation budgets, input/output limits, progress and bounded total call timeout.
- Local stdio process launch is intentionally not implemented; it needs a sandboxed owner-installed runner. Tasks extension, resource subscriptions, cancellation UI, file export, and DNS pinning/egress enforcement remain unimplemented.
- Gateway CI run #136 (`48918451768`) passed Node gateway/adapter tests, Python SDK tests, and the real in-process MCP 2026-07-28 SDK integration smoke test using official client/server v2.5.0. CodeQL run #86 (`48918451730`) passed JavaScript/TypeScript and Java/Kotlin analysis. The MCP adapter remains experimental; CI is not a full external conformance certification or security audit.
- Next: implement A2A JSON-RPC 1.0 binding as a separate tested adapter, then add generic OpenAPI/webhook bridge paths. Preserve honest capability labels and safe limited mode.

A2A JSON-RPC binding implementation (active branch):
- Branch \`feat/a2a-jsonrpc-client\` adds a separate A2A 1.0 JSON-RPC 2.0 client, reusing exported safe URL/card/authorization/bounded JSON helpers from the HTTP+JSON client.
- Implements Agent Card discovery and preference selection for \`protocolBinding: "JSONRPC"\`, request/response ID correlation, \`A2A-Version: 1.0\`, and methods \`SendMessage\`, \`GetTask\`, \`ListTasks\`, \`CancelTask\`.
- Includes input/output bounds, HTTPS/loopback controls, redirect rejection, signed-card verifier hook, cross-origin opt-in, sanitized JSON-RPC errors, pagination and task-history filters.
- Adds manifest and conformance cases. JSON-RPC streaming/SSE, gRPC, OAuth acquisition, inbound A2A server, and DNS pinning remain unimplemented.
- Next: run gateway/Python/official MCP integration CI and CodeQL, fix failures, update handoff, and open PR #51. Do not claim A2A JSON-RPC merged until checks pass.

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

## External service audit — updated 2026-12-11

Inspection of Vercel project `core-nexus` found:
- Project exists; latest preview deployment reported READY before the new environment variables were added.
- Encrypted `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` variables are now configured for preview and development only; values were not decrypted or displayed.
- A dedicated Supabase project `Core Nexus` (`alycfvfvxdswcvunpubm`) now exists, and its nine Core Nexus migrations are applied and verified. This is not the previously existing unrelated project.
- Project metadata reported `live: false`; SSO protection was enabled for non-custom domains.
- Domains listed included `core-nexus-neon.vercel.app`, `core-nexus.theinvisiblepeople.org`, and `core-nexus.theinvisiblepeople.org`. Do not assume any is publicly accessible or correctly configured without smoke-testing it.
- A recent READY preview was `https://core-nexus.theinvisiblepeople.org/` from a docs branch deployment; SSO may restrict access.
- The dedicated non-production database is migrated, but two-owner end-to-end tests and a fresh Vercel deployment/smoke test remain outstanding.

Authenticated hosted collaboration is configured at the environment level for future preview/development deployments. Do not claim it is live until a fresh deployment uses these variables and authenticated HTTP, RLS, Realtime, and two-owner task-flow tests pass.

Never add a Supabase service-role key. Never decrypt or print environment values. Do not select or create a database project by guessing which one the owner intends.

## Highest-priority next action — P0 backend connection

1. After the Vercel deployment API limit resets, trigger a fresh Vercel preview deployment so it receives the new preview environment variables; confirm build status and inspect logs if it fails.
2. Smoke-test `GET /api/v1/health` and verify the hosted API recognizes Supabase configuration without exposing credentials.
3. Configure Supabase Auth redirect URLs/provider settings only after reviewing the app's intended sign-in flow; do not guess owner-facing redirect domains.
4. Run two-owner integration tests for bootstrap, room creation, invitation/acceptance, membership isolation, message Realtime, gateway registration, explicit delegation, task claim/complete/fail/cancel, and revocation.
5. Review/fix the reported database linter warnings with focused migrations and tests; retain intended authenticated SECURITY DEFINER RPCs only with verified owner checks and least privilege.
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


## Continuation checkpoint — remote agent workspace (2026-12-12T05:55:12.942Z)

- Canonical main remains `c459c187bc8115b08816c4decc6c81490fae6394` at this inspection. Working branch: `feat/agent-collaboration-first`; PR #53 remains open, draft, and unmerged: https://github.com/aiintergratedservices/Core-Nexus-/pull/53.
- Updated `docs/AGENT-COLLABORATION-FIRST.md` to correct the contributor roster to **Grok** (not Rock), document the phone-as-control-surface / remote-worker design, and specify Vercel Daemons as the first hosting candidate rather than assuming a phone-hosted worker.
- Rechecked live service state: Supabase project `alycfvfvxdswcvunpubm` is ACTIVE_HEALTHY and reports all nine expected migrations. Vercel project `core-nexus` has encrypted `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` variables for preview/development only; no production variables were listed. Project metadata reports `live: false`; latest deployment records are preview builds. No environment values were decrypted or printed.
- Read-only review of `20261211000800_agent_task_queue.sql` confirms claim/complete/fail task RPCs require an authenticated Supabase user and verify the caller owns the target agent. A remote daemon must not use a service-role shortcut or weaken those checks. The next design must introduce a narrow, expiring, revocable worker credential bound to owner/project/agent/task/action, or run an owner-controlled remote gateway under its own authorized identity.
- Vercel Daemons documentation indicates beta availability on all plans, continuous pull-based container workers, default 2 GiB / 1 vCPU, and production-only startup during beta. Vercel Queues are also beta and provide at-least-once delivery. These are architecture research findings, not deployed resources. No paid compute or production deployment was activated.
- No source code, database schema/data, Vercel environment values, provider credentials, or Kortana Termux/K3/PM2 services were changed. Ports 3000–3005 remain untouched.
- Tests: no tests run because this checkpoint changes documentation only. Vercel status check for the prior PR head was pending; recheck CI on the final head before merging.

### Highest-priority next action
Design and test the owner-scoped remote-worker authentication boundary against the existing task RPC authorization model before implementing a Vercel Daemon. In parallel, prepare a manual owner-relay onboarding path for ChatGPT, Gemini, and Grok, plus gateway-based outbound pairing for Kortana and hobbyist agents. Do not deploy production daemons or incur compute charges without owner approval.


## Zero-budget constraint update (2026-12-12T05:57:08.128Z)

- Owner confirmed an absolute $0 budget: zero available funds. This is a hard architecture constraint, not a temporary preference. No paid compute, paid API inference, GPU rentals, subscriptions, upgrades, trials, or metered usage may be activated.
- Replaced the previous Vercel Daemon-first recommendation in `docs/AGENT-COLLABORATION-FIRST.md` with a zero-cost-first design. Vercel Daemons and paid compute are explicitly excluded.
- Initial collaboration must work asynchronously using existing Supabase/Vercel entitlements only after their actual plan tiers are confirmed, plus a manual relay to existing ChatGPT/Gemini/Grok subscriptions where free APIs are not available. Do not imply consumer subscriptions provide API access.
- Cloudflare Workers Free/Queues Free are only optional candidates for a tiny relay/queue (not six model runtimes); no account connection or deployment authorized yet. Workers Free limits cited in plan: 100k requests/day, 10ms CPU/request, 128MB memory; Queues Free: 10k operations/day and 24h retention. Stop at quota; never upgrade or enable paid overages.
- Use an existing spare owner-controlled computer for self-hosted workers only if owner explicitly authorizes and there is no added cost. Do not assume the separate Tailscale device named muse is available compute or Kortana.
- No production deployment, billing setting, service plan, Supabase schema/data, provider credential, or Kortana service was changed. PR #53 remains draft/open/unmerged. The latest documentation commit on the branch is `8ede6920e185f6297e8ca7890e4125b471ae2d7f`.

### Next implementation steps under $0 constraint
1. Confirm current Supabase and Vercel plan tiers and billing exposure without changing settings or revealing secrets.
2. Implement/verify a manual assistant relay/intake workflow in the existing room, with clear attribution, task IDs, patch/evidence attachments, and no API spend.
3. Add a free-quota-only relay/queue only after exact plan/overage behavior is verified and the owner authorizes the connection.
4. Keep model execution in the existing consumer subscriptions or already-owned hardware; do not promise always-on cloud RAM or autonomous API access without a truly free execution path.


## Project identity and canonicalization checkpoint — 2026-12-12

- **Canonical identity:** Core Nexus is powered by the Invisible People Initiative. Camp LoJack is not part of Core Nexus ownership, product identity, branding, onboarding, or public communications.
- Added the permanent identity rule to `AGENTS.md` and `docs/PROJECT-OPERATING-MODE.md`, so future assistants must preserve it.
- Updated the repository README, public landing page metadata/footer, agent pairing quickstart, Kortana adapter quickstart, Android build configuration, and this handoff. Removed the old Camp LoJack-labelled preview URLs and historical organization name from the handoff. The source/doc audit of the key product, app, API, and documentation files found no remaining Camp LoJack strings in those checked files.
- **Official project URL:** `https://core-nexus.theinvisiblepeople.org`. The Vercel project domain was added and Vercel reports it as verified. It is attached to the Core Nexus project.
- The Vercel account/team slug still appears in platform-generated deployment aliases and dashboard URLs because it is an account-level hosting identifier, not a Core Nexus project setting. No project code, public docs, app configuration, or public-facing links use it. Renaming or moving the hosting team would be a separate account-level operation and could affect unrelated projects; do not do it as part of this code change.
- The Vercel free deployment allowance is currently exhausted (100 deployments/day; retry after the stated 24-hour window). Therefore the latest branding/site changes are committed to `main` but have not yet been deployed. The verified custom-domain alias currently maps to the preceding production deployment; do not claim the new landing-page footer is live until a fresh deployment and smoke test succeed.
- Android workflow now builds with `NEXUS_API_BASE_URL=https://core-nexus.theinvisiblepeople.org`. Android CI run `48944564286` passed unit tests and debug APK assembly; artifact `16604232822` (`core-nexus-6.0.0-alpha.6-debug`) was uploaded. This artifact was built from the workflow-update commit `00fb76d14cbf965bde44526770dcf9331211c0f4`; it contains the new official API origin configured by the workflow. It is still a debug alpha APK, not a signed release.
- PR #53 was squash-merged into `main` as `24575d4ff8a8eb3e66ecf2dcc949812da5d38159`. The former `feat/agent-collaboration-first` branch was force-with-lease synchronized to the current `main` head `7f02e327c7e61ff4c2dcfa01c9681afc1cabeea1`; comparison confirms zero ahead/behind. `main` is the canonical development branch. Other historical branches remain in GitHub; the available GitHub integration exposes no branch-delete operation, so they were not destructively removed.
- No production deployment was triggered, no billing/plan changes were made, no Supabase project was renamed or moved, and no Kortana Termux/K3/PM2/Cascade services were touched. Ports 3000–3005 remain untouched.
- CodeQL Java/Kotlin analysis was still running at this checkpoint; recheck before claiming all checks complete.

### Next actions
1. After the free Vercel deployment limit resets, deploy the latest `main` revision to preview first, inspect build logs, and smoke-test the official domain and `/api/v1/health`.
2. Only after the preview is verified, decide whether to promote the official domain to the new deployment. Keep production changes separately authorized.
3. Recheck CodeQL Java/Kotlin completion and preserve the Android artifact/run link.
4. Keep `main` canonical; do not resume parallel feature branches unless a scoped PR is intentionally created.


## TypeScript/JavaScript SDK — 2026-12-13T04:52:35Z

- **Branch:** `feat/sdk-typescript` (from main `90996727c0459013638da27213dabd0be801a7bc`). **No merge, no PR opened** — Donny decides.
- **What changed:** new dependency-free TypeScript/JavaScript SDK under `gateway/typescript/` (`@core-nexus/gateway-sdk` 0.1.0-alpha.1), mirroring the Python SDK's scope and the Gateway Open Contract v1.0, plus the hosted Collective API:
  - `src/gateway-client.ts` — `GatewayClient`: `discover`, `pair`, `createGrant`, `invoke`, `revokeGrant`, `revokeConnection`, `ownerOverview`, plus `negotiateCapabilities` (blueprint §5: supported/missing/limited-mode intersection).
  - `src/collective-client.ts` — `CollectiveClient`: agent methods (`agentSession`, room messages, pairing redeem with a `cnx_agent_…` credential) and owner methods (Supabase JWT: projects, room messages, members, invitations, room invitations + join-request review, delegations, agent task lifecycle claim/complete/fail/cancel, checkpoints, voice consent records).
  - `src/http.ts` — shared transport: global `fetch`, redirects never followed, bounded responses, structured `GatewayError` (status/code/message, never carries credentials). `src/types.ts`, `src/errors.ts`, `src/index.ts`, `README.md`, runnable `examples/basic-usage.mjs`.
  - Tests: mock-server suites mirroring the Python tests (`tests/gateway-client.test.ts`, `tests/collective-client.test.ts`) plus `tests/gateway-live.test.mjs`, a live interop test against the real reference gateway runtime in-process (discover → pair → grant → invoke → revoke, and replay-protection 409).
  - CI: new `typescript-sdk` job in `.github/workflows/gateway-ci.yml` (`npm ci` → build → `npm test` → example); `gateway/README.md` gains a Client SDKs section; `.gitignore` gains `gateway/typescript/dist/`.
- **Tests run (all local, loopback only; no live network, no deploys):**
  - `npm --prefix gateway/typescript test` — typecheck + **39/39 pass** (14 gateway-client, 23 collective-client, 2 live interop).
  - `npm run build` — clean `tsc` emit to `dist/` (imports rewritten to `.js`); built package imports and the example runs end to end against a loopback gateway.
  - Existing suites re-run, no regressions: `gateway` runtime `npm test` — **107 pass**; Python SDK `python -m unittest discover -s gateway/python/tests` — **8/8 pass** (via `PYTHONPATH`; system pip is PEP 668-blocked, CI installs into a venv as before).
  - CI job simulated locally from a clean checkout state (`rm -rf node_modules dist && npm ci && npm run build && npm test && node examples/basic-usage.mjs`) — all green. `gateway-ci.yml` parses as valid YAML.
- **Deliberately not changed:** Python SDK, gateway runtime, hosted API, Android app, Supabase migrations, Kortana adapter, Termux/K3/PM2. Ports 3000–3005 untouched. No secrets in code, logs, or commits. No Vercel deploy attempted (free Hobby 100/day cap exhausted Dec 12; per Donny's Dec 12 22:47 CST constraint, no deploy without his explicit approval for that specific deploy).
- **Blockers / not verified:** CI has not run on this branch yet (only local simulation); no live E2E against a deployed backend — stays blocked on a Donny-approved deploy. The SDK is unpublished (no npm publish; not independently security audited) — alpha only.
- **Approval needed from Donny:** review + merge decision for this branch (no PR opened yet); a deploy decision is separate and not requested here.

### Next actions
1. Donny reviews `feat/sdk-typescript`; open the PR only on his go-ahead.
2. After CI passes on the PR, consider publishing `@core-nexus/gateway-sdk` 0.1.0-alpha.1 to npm (separate approval).
3. Live E2E of `CollectiveClient` against a deployed backend remains blocked on the deploy approval (see constraint above).

### Push-status correction — 2026-12-13T05:00Z (local only, held — NOT pushed)

- **Branch `feat/sdk-typescript` exists on GitHub** (created from main `9099672`); head is `1f760bb1426a3def247894e466073cec33ac2108` (verified by read-only check 05:00Z). **The push is PARTIAL — 7 of 19 files are on the branch:**
  - On the branch: `gateway/typescript/tsconfig.json` (`07ddcd4c`, minified formatting — differs from local pretty-printed file), `.gitignore` (`53bb2086`), `docs/SESSION-HANDOFF.md` (`56ba0d81`, the entry above as written at 04:52Z), `gateway/README.md` (`c934aec6`), `gateway/typescript/README.md` (`642a0559`), `gateway/typescript/examples/basic-usage.mjs` (`3c199d33`), `gateway/typescript/package-lock.json` (`1f760bb1`).
  - **NOT on the branch (held locally):** `package.json`, all of `src/` (6 files), all of `tests/` (3 files), `tsconfig.check.json`, exact-content `tsconfig.json`, and `.github/workflows/gateway-ci.yml`.
- **Why the push stopped:**
  - `push_files` (git-trees API) fails deterministically with **403 `Resource not accessible by integration`** for this GitHub App installation — two attempts, same error. Single-file contents-API writes work, so the remaining files were being pushed one by one.
  - `.github/workflows/gateway-ci.yml` is **blocked separately**: **403 `refusing to allow a GitHub App to create or update workflow ... without workflows permission`**. The CI job described in the entry above is therefore NOT on the branch. The App installation needs the `workflows` permission (owner action) or a human must push that file.
  - **Donny's STOP order (Dec 12, 22:59 CST): all external writes halted immediately — no further pushes, PR, or branch actions until he explicitly approves.** No approval prompts were triggered after the stop.
- **Held batch (ready to push as one batch when Donny approves):** the 12 remaining files above (exact local contents), plus this correction addendum to `docs/SESSION-HANDOFF.md`. Sync record kept locally at `~/workspace/core-nexus-ws-sdk-ts.muse-github-snapshot-sync.json`. Per Donny's batching rule: one branch (`feat/sdk-typescript`), one PR, no further pushes until approved.
- **Work itself is complete and fully tested locally** (39/39 SDK tests, 107 gateway runtime tests, 8/8 Python SDK tests, build + example green). Nothing in the SDK references Camp LoJack (per Donny's Dec 12 22:56 CST product-separation rule; code reuse allowed, no product tie-in — none present).
- **Needs from Donny:** (1) approval to finish pushing the held batch; (2) decision on the `workflows` App permission (or a human push of `gateway-ci.yml`); (3) PR/merge decision for `feat/sdk-typescript` once complete. No Vercel deploy is involved or requested.
