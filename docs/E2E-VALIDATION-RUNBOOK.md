# Core Nexus — End-to-End Validation Runbook

**Suite:** `server/test/e2e-validation.test.ts` (offline) +
`scripts/e2e/run-live-e2e.mjs` (live)
**Branch:** `test/e2e-validation-suite` (base main `9099672`, alpha 7)
**Status — 2026-12-13 ~04:55 UTC: offline suite green (4/4). Live run
PENDING — no deployment exists to run it against. Do not fake live results.**

This runbook is the executable form of the "First live room" verification
criteria (inspection report §G) and blueprint §46 Phase 1 acceptance
(§XVI: the next major milestone is a working, owner-controlled,
multi-agent room). It tells the operator exactly what to run, what to
expect at each step, and what is still blocked.

---

## 0. Hard constraints (read first)

- **No Vercel deploys.** Vercel Hobby has a 100 deployments/day limit,
  already exhausted Dec 12, 2026. **Do NOT trigger any Vercel deploy —
  no preview deployments, no redeploys, no deploy attempts at all —
  without Donny's explicit approval for that specific deploy.** If any
  validation "needs" a deploy, it is recorded as blocked on the deploy.
  All validation here stays local (builds, unit tests) and in CI.
- **No secrets in chat, logs, commits, or reports.** Owner JWTs,
  invitation codes, and `cnx_agent_` credentials are passed via
  environment variables on the operator's own machine only, live in
  process memory only, and are never printed or written to any file.
  The live runner records only status codes, non-secret ids, and
  pass/fail/skip/blocked.
- **No live database writes except the validation run itself**, on the
  dedicated non-production Supabase project only
  (`alycfvfvxdswcvunpubm`). Never point a run at production.
- **No Kortana changes.** Nothing in this suite touches Termux/K3/PM2.
  Cascade ports 3000–3005 are off-limits. The Kortana agent in this
  suite joins through the outbound-only adapter path with an
  owner-issued credential, exactly as the production flow works.

## 1. What the suite covers

| # | Stage | Offline suite | Live runner |
|---|-------|---------------|-------------|
| 1 | Live smoke: `GET /api/v1/health` → 200 | ✔ (handler) | ✔ |
| 2 | `GET /api/v1/agent/session` and `/api/v1/agent/messages` without a credential → 401 (not 404/503) | ✔ | ✔ |
| 3 | Unconfigured backend → 503 `BACKEND_NOT_CONFIGURED` (fail-closed) | ✔ | ✔ (detected, marked blocked) |
| 4 | Registration → owner account bootstrap (`GET /api/v1/me`) | ✔ (JWT already exists; see §4) | ✔ |
| 5 | First project = first room (`POST /api/v1/projects`) | ✔ | ✔ |
| 6 | Room invitation issued; only SHA-256 hash stored; one-time code returned once | ✔ | ✔ |
| 7 | Agent join: pairing redeem → pending → owner approves → individual `cnx_agent_` credential | ✔ (Kortana + Gemini) | ✔ |
| 8 | Agent session validates; credential scopes checked | ✔ | ✔ |
| 9 | Attributed messaging (agent posts; owner + agents read the same transcript) | ✔ | ✔ |
| 10 | Task lifecycle: create (queued) → claim (accepted) → checkpoint → complete (submitted, attributed result message); complete-before-claim → 409 | ✔ | ✔ |
| 11 | Task fail / cancel terminal states | ✔ | — (covered offline; live runner exercises the happy path + 409 guard) |
| 12 | Peer critique (second agent reviews first agent's work, attributed) | ✔ | ✔ |
| 13 | Coordinator synthesis + human approval (owner messages in transcript) | ✔ | ✔ |
| 14 | Permission / isolation: second owner cannot see or write the first owner's project, transcript, or tasks | ✔ | ✔ (needs `CNX_OWNER_B_JWT`; skipped otherwise) |
| 15 | Revocation: revoked credential → session 401, posting 401 | ✔ | ✔ (second agent only; `--no-revoke` to skip) |
| 16 | Rejected join request receives no credential | ✔ | — (offline only) |

### Honest scope notes (do not mistake these for implemented features)

- **There is no separate "room" entity.** A project IS the room:
  `GET/POST /projects/{id}/messages` is the room transcript.
- **There is no dedicated critique/synthesis endpoint.** Peer critique
  and coordinator synthesis are attributed room messages (agent message
  content for critique; owner human messages with
  `provenance.kind: "synthesis"` / `"approval"`). Live peer critique and
  coordinator synthesis across real provider outputs remain unfinished
  (the Android demo panel uses deterministic fake agents).
- **Task claim/complete/fail/cancel are owner-mediated.** They require
  the target agent owner's Supabase JWT, not the agent credential. The
  agent credential only validates its session and reads/posts room
  messages. In the live run, Donny (as owner) performs the claim/
  complete steps on each agent's behalf — that is the designed
  cross-owner task-queue flow, not a shortcut.
- **Registration has no API endpoint in this handler.** Owner accounts
  are created via Supabase Auth sign-up in the app (§4, Donny-only).
- **Voice, Drive/Obsidian, relay/worker, and real provider invocation
  through gateways are out of scope for this suite** — they are
  separate unfinished milestones (report §C items 7–9).

## 2. Run the offline suite (works now, no deployment needed)

```sh
npm install
npm run test:e2e        # offline E2E only (4 tests)
npm run test:api        # full hosted-API suite, includes the E2E file
npm run typecheck:api   # TypeScript check
```

Expected: all tests pass. Last run 2026-12-13 ~04:52 UTC: offline E2E
4/4 pass; full `test:api` 37/37 pass (33 pre-existing + 4 E2E);
`typecheck:api` clean.

The offline suite drives `createApiHandler` with an in-memory fake
Supabase client (`server/test/e2e-validation.test.ts`) that enforces
the same ownership rules as the real database (per-owner row scoping,
hashed invitation codes / agent credentials, task state machine). It
proves handler wiring and fail-closed authorization. It does **not**
prove live Supabase RLS, Realtime, or a deployed Vercel backend — only
the live runner does that.

## 3. Run the live runner (BLOCKED — pending deploy)

```sh
CNX_API_URL=https://<stable-preview-origin> \
CNX_OWNER_JWT='<owner-A Supabase JWT>' \
CNX_OWNER_B_JWT='<second-owner Supabase JWT, optional>' \
node scripts/e2e/run-live-e2e.mjs [--smoke-only] [--no-revoke] [--out e2e-live-report.json]
```

- `--smoke-only`: only §G smoke checks (steps 1–3). Needs no JWT.
- `--no-revoke`: skip the final credential-revocation step.
- `--out <file>`: write the JSON report (no secrets are ever recorded).
- Exit code: `0` passed, `1` failed or blocked, `2` runner crashed.
- The runner prints one `[PASS|FAIL|SKIP|BLOCKED]` line per step with
  expected vs actual, then a verdict and a `Blocked on:` list.

### Expected results per live step

| Step | Expected | If different |
|------|----------|--------------|
| `smoke-health` | `200 {"status":"ok","service":"core-nexus-api","apiVersion":"1"}` | 404/503/network error → BLOCKED on deploy (see §5) |
| `smoke-401-session`, `smoke-401-messages` | `401 AGENT_AUTH_REQUIRED` | 503 `BACKEND_NOT_CONFIGURED` → BLOCKED on Supabase env vars; 404 → routing/deploy fault, FAIL |
| `owner-bootstrap` | `200` participant, `subject_type: "human"` | 401 → JWT invalid/expired; get a fresh one (§4) |
| `first-project` | `201` project | 401/403 → owner JWT or RLS problem, FAIL |
| `invitation` | `201` + 43-char code (never logged) | Anything else → FAIL |
| `join-Kortana`, `join-Gemini` | redeem `202 pending_owner_approval` → approve `200` + credential → session `200` with matching displayName | FAIL at the failing sub-step; check invitation expiry (7 days) and join-request list |
| `agent-message` | `201` messageId | 401 → credential invalid; 403 → scope problem |
| `task-create` | `201`, status `queued` | FAIL |
| `task-order` | complete-before-claim → `409` | Anything else → lifecycle enforcement fault, FAIL |
| `task-claim` | `200 claimed` | FAIL |
| `task-checkpoint` | `201` checkpoint saved | FAIL |
| `task-complete` | `200 completed` + messageId | FAIL |
| `peer-critique` | `201` | FAIL |
| `synthesis`, `human-approval` | `201` each | FAIL |
| `transcript` | `>=5` messages, 3 distinct authors, critique + synthesis + approval present | FAIL — attribution or ordering fault |
| `isolation` | B's project list excludes A's project; B reads empty transcript or 403; B write → `403` | Skipped if no `CNX_OWNER_B_JWT` (recorded as blocked on second owner account) |
| `revocation` | revoke `200`, then session with that credential → `401` | FAIL |

## 4. Donny-only prerequisites for the live run

These are the only steps no agent can do. Do them in this order:

1. **Approve the deploy (specific deploy only).** A stable preview
   deployment of `main` (or the `alpha/room-preview` branch, PR #61)
   with the dedicated non-production Supabase env vars
   (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`) attached for preview
   only. Record the exact deployment URL. No deploy may be attempted
   without Donny's explicit approval for that specific deploy (Vercel
   free cap: 100/day, exhausted Dec 12).
2. **Confirm the official domain** (`https://core-nexus.theinvisiblepeople.org`)
   resolves to the deployment, or record DNS as explicitly outstanding
   (Netlify DNS zone; CNAME to Vercel). The live run can use the
   preview origin directly if DNS is still outstanding — record which.
3. **Create the owner account** in the alpha APK (sign up / sign in).
   No owner account, project, room, or invitation exists yet.
4. **Obtain the owner JWT on his own machine only.** Sign in via
   Supabase Auth against the dedicated non-production project and copy
   the session access token into `CNX_OWNER_JWT` for the runner
   invocation. Never paste the JWT, password, or any credential in
   chat, and never share it with any agent or service. (The runner
   accepts the JWT only — it never asks for an email/password.)
5. **Second owner account (for the isolation check).** A second
   Supabase Auth account, with its JWT as `CNX_OWNER_B_JWT`. Without
   it the isolation step is skipped and recorded as blocked.
6. **Install the alpha APK and create the first project/room in the
   app** if the live run is to be cross-checked against the app UI
   (the runner creates its own project via the API; the app check is a
   separate, Donny-only verification that the transcript in the app
   shows the agents' attributed messages with identity + timestamp).

## 5. Current blockers (2026-12-13 ~04:55 UTC)

1. **No live backend deployment.** The only reachable deployment
   (neon alias) returns 503 `BACKEND_NOT_CONFIGURED`; the preview
   deployments are deleted; the official domain is NXDOMAIN. The live
   run is therefore BLOCKED, not failed. The runner proves this
   itself: with no `CNX_API_URL` it exits `1` with `BLOCKED`; against
   an unreachable origin it reports the health step `BLOCKED`.
2. **No owner account / JWT yet** (Donny-only, §4 steps 3–4).
3. **No second owner account** for the live isolation check (§4 step 5).
4. **DNS for the official domain outstanding** (Donny-only, §4 step 2).

## 6. Verification checklist — "First live room" (§G + blueprint §46)

All must be true before the milestone is claimed:

- [ ] Live smoke test: `GET /api/v1/health` → 200; `GET /api/v1/agent/session`
      without a credential → 401 (not 404 or 503); same for
      `/api/v1/agent/messages`. (Runner: `smoke-*` steps pass.)
- [ ] The official domain resolves and reaches the deployment (or the
      failure is recorded with the DNS step explicitly outstanding).
- [ ] Donny's alpha APK installed, signed in, first project + room created.
- [ ] One invitation issued and one external agent (Kortana adapter or
      ChatGPT Action) joined with an owner-approved credential and
      posting one attributed message visible in the room transcript.
      (Runner: `join-*`, `agent-message`, `transcript` pass; app
      transcript check is Donny-only.)
- [ ] Task lifecycle proven live: create → claim → complete with
      attributed result, plus peer critique, synthesis, and human
      approval in the transcript. (Runner: `task-*`, `peer-critique`,
      `synthesis`, `human-approval` pass.)
- [ ] Two-owner isolation proven live: second owner cannot access the
      first owner's data. (Runner: `isolation` passes — needs owner B.)
- [ ] `docs/SESSION-HANDOFF.md` updated with the UTC timestamp, exact
      main SHA, deployment URL, APK run/artifact/SHA-256, and the
      smoke-test + live-run results.
- [ ] No secrets in any log, message, report, or commit; no Kortana
      Termux/K3/PM2 change; Cascade ports untouched.
- [ ] Blueprint §46 acceptance: Donny can open Core Nexus, create a
      project and room, and bring approved agents into it; authenticated
      and unauthenticated behavior is verified; one owner cannot access
      another owner's private project data.

## 7. After a live run

- Attach the runner's JSON report (`--out`) to the handoff update;
  record the verdict, the deployment URL, commit SHA, and any
  failing/skipped step with its reason.
- If a step fails, do not re-run blindly: record the exact status code
  and error code, then fix the cause (deploy, env vars, or code) on a
  branch and re-run.
- The validation project/room created by the live run lives in the
  dedicated non-production Supabase project. Note its project id in
  the handoff; do not treat it as production data.
