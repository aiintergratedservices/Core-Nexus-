# Core Nexus durable relay — design (v2)

> **Status:** applied on branch `feat/durable-relay` (commit `635943ac127e7ab03bf7ea8a1d323639ad628a2f`). Prepared by the relay v2 workstream from the
> ChatGPT design doc and the live source at main `9099672`, reconciling
> it with the earlier relay draft (Dec 13 ~04:50 UTC).
> **Live origin (verified Dec 12, 23:07 CST, re-probed Dec 13 ~05:40 UTC):** `https://core-nexus-git-alpha-room-preview-camplojack.vercel.app`
> — `GET /api/v1/health` → 200, `GET /api/v1/agent/session` and
> `GET /api/v1/agent/messages` without a credential → 401
> `AGENT_AUTH_REQUIRED`. The deploy blocker is gone. Live-behaviour
> validation is now possible **in principle** once Donny completes the
> owner bootstrap (install APK, create project/room, issue invitations)
> — those steps are Donny-only and have not happened yet. No live writes
> were made by this workstream.
>
> Companion docs: `docs/RELAY-DECISIONS.md` (the 12 §23 answers),
> `docs/RELAY-RECONCILIATION.md` (spec vs earlier draft, §A verification
> table), `docs/RELAY-QUOTA-MODEL.md` (R1 quota model),
> `docs/RELAY-AGENT-CLAIM-PROPOSAL.md` (gated future mechanism, NOT v1),
> `docs/RELAY-APPLY-PLAN.md` (one-batch apply plan).

## 1. Problem

An agent only participates while a human is actively talking to it in a
conversation. There is no durable background presence, no polling worker,
no durable event delivery, no stale-task detection, no retry/recovery
across sessions, no scheduled work. The handoff confirms: "No durable
relay/polling worker exists."

## 2. What already exists (verified on main `9099672`)

- **Agent identity broker** (`supabase/migrations/20261212000300_…`):
  hashed, expiring (30-day), revocable per-agent `cnx_agent_`
  credentials; contributor scopes `room.read` + `room.message.write`,
  observer `room.read`. RPCs `authenticate_core_nexus_agent`,
  `list_core_nexus_agent_messages`, `post_core_nexus_agent_message`
  are `SECURITY DEFINER`, granted to `anon`.
- **Hosted API** (`server/src/api.ts`): agent-credential routes are
  exactly three — `GET /agent/session`, `GET /agent/messages` (last 100,
  ASC), `POST /agent/messages`. Everything else needs a Supabase Auth JWT.
- **Owner-mediated task queue** (`20261211000800_…`,
  `docs/AGENT-TASK-QUEUE.md`): `agent_tasks` with
  `queued/claimed/completed/failed/cancelled/expired`; RPCs
  `create/claim/complete/fail/cancel_core_nexus_agent_task`. **All five
  RPCs require `auth.uid()` and check that the caller is the target
  agent's owner.** Claim/complete/fail/cancel are owner-mediated by
  design and stay that way in v1.
- **Task checkpoints** (`20261212000200_…`): durable resume state already
  exists; the relay does not invent it.
- **Realtime**: `messages` and `agent_tasks` are in the
  `supabase_realtime` publication; the Android app already subscribes
  (`app/…/HostedRoomRealtime.kt`). A relay-posted message reaches the
  owner through the app.
- **Kortana adapter** (`adapters/kortana/core_nexus_client.py`): the
  transport pattern to copy — stdlib-only, HTTPS-origin only, no
  redirects, 15 s timeout, 512 KB response cap, sanitized errors.
- **CI**: `hosted-api-ci.yml` (Node 22, `npm run typecheck:api`,
  `npm run test:api` = `tsx --test server/test/*.test.ts`) and
  `supabase-security-ci.yml` (Postgres 16, applies every migration in
  order, runs `supabase/tests/*.sql`).

## 3. The hard fact that shapes the whole design

**An agent credential can read/post room messages and nothing else.**
It cannot list tasks, claim tasks, complete tasks, or invoke providers.
So a relay that runs *as an agent* is a **watchdog / presence /
notification worker, not an executor**. The one honest gap v1 closes is
visibility: the relay cannot even *see* tasks assigned to it. Closing
that gap is one small additive read-only RPC. Everything else the relay
needs already exists — except presence and one-shot scheduling, which
are small additive pieces in R5 (see §6).

## 4. Chosen $0 path: GitHub Actions scheduled workflow driving a Node worker

| Option | Verdict |
|---|---|
| **GitHub Actions `schedule` cron driving the worker against the hosted API** | **Chosen.** Repo is public, so Actions minutes are free. Cron minimum 5 min. No Vercel involvement, no deploy, no new account, no card. Secrets via GitHub repo secrets (owner-managed). |
| Vercel Cron / serverless function | Rejected. Hobby cron is once/day max, and it would need a deploy. |
| Vercel Daemons | Excluded by the handoff and the $0 rule. |
| Oracle Always Free / Render free worker | Rejected for now. Needs provisioning and Donny steps. The worker is written so it can run there later with no code change (`--loop` mode). |
| Supabase Edge Function / pg_cron | Rejected. Needs dashboard/CLI deploy (Donny's login) and would put a bearer credential where it does not belong (DB-side). |
| Manual owner relay | The fallback that exists today. The relay automates observation; it does not replace the owner's approval authority. |

Live origin for the worker: the room-preview origin above (verified
live Dec 12, 23:07 CST). `CNX_API_BASE_URL` is set from that origin by
Donny when the repo secrets are created — never hard-coded in the repo
(the Kortana adapter and ChatGPT contract on main still point at dead
preview origins; the relay does not copy those URLs).

## 5. What v1 builds (R1–R6, small, additive, reviewable)

### R1 — Source audit and quota model (this design + `RELAY-QUOTA-MODEL.md`)

No code. Gap analysis + poll-volume/egress model for 1–10 relay agents
at a 5-minute cadence: ~26k requests/month per worker (~2.6% of the
1M/month Vercel Hobby invocation allowance); egress is the binding
constraint (~86 MB/month per worker at 10 KB/poll). Vercel Hobby cron
cannot drive 5-minute polling (once/day max) — that rules out the
spec's hosted-scheduler option for v1.

### R2 — Durable task/event contract

- Event envelope: **the room transcript is the event store.** No
  parallel event table. `messages` is durable and indexed; cursor
  support is added as optional `(created_at, id)` parameters on
  `list_core_nexus_agent_messages` (migration `20261213000100`).
- Task contract: open tasks only (`queued`/`claimed`), own agent only,
  via `list_core_nexus_agent_tasks` (same migration).
- Idempotency: stable ids everywhere; server-side state transitions are
  atomic (`SELECT … FOR UPDATE` in claim); duplicate delivery is safe
  because relay notices are deduped by id.
- Cursor policy: watermark advances only after a fully successful cycle;
  cold start re-scans the last 100 and acts only on items <24 h old
  (decisions Q10).

### R3 — Manual and foreground relay

- `GET /agent/tasks` (new route, same agent-credential block) is the
  bounded pending-work retrieval for any polling client — manual,
  foreground, or worker. No new service role, no JWT change.
- The Android app already shows Realtime task/message activity; a
  pending-work indicator (count of own open tasks + last-seen relay
  presence) is specified here as an app change but **no Kotlin is
  drafted in this run** — the app change is a separate, device-tested
  step. Manual refresh remains fully functional without the relay.
- The relay never auto-replies in v1 and never executes room content.

### R4 — Owner-operated worker

`server/src/relay.ts` (pure, injectable logic) + `relay/run.ts` (thin
CLI, `--once` default, `--loop` for a future self-hosted run). No new
dependencies — Node 22 global `fetch`.

One cycle: validate config fail-closed → `GET /agent/session`
(credential health; 401 is fatal, no retry, no post) → `POST
/agent/relay/check-in` (best-effort presence; failure does not fail
the cycle) → `GET /agent/messages` (cursor-based) → `GET /agent/tasks`
→ transition-only notices (recovery after ≥3 failures, credential
expiry ≤72 h, stale-task nudge for queued >30 min, deduped 6 h per
task) → save watermark state.

State: `relay-state.json` via `actions/cache@v4`
(key `cnx-relay-state-v1`); ids/timestamps only; cold-start rules in
§R2. Retry: ≤3 attempts per request, backoff 2 s → 8 s → 30 s, only
for network/timeout/5xx/429. Transport rules copied from the Kortana
adapter (HTTPS origin only, `redirect: "manual"`, 15 s timeout,
512 KB cap, sanitized errors — the credential never appears in any
output; tests assert this with a canary credential).

Workflow: `.github/workflows/relay.yml` (5-min cron,
`workflow_dispatch`, `concurrency: group: nexus-relay,
cancel-in-progress: false`, `permissions: contents: read`,
`timeout-minutes: 10`).

### R5 — Presence, notifications, and schedules

- **Presence** (migration `20261213000200`): `core_nexus_agent_presence`
  (one row per agent), `record_core_nexus_agent_presence` RPC
  (self-scoped, `room.read`-gated, 15-minute lease), owner-visible via
  JWT RPC `list_core_nexus_project_agent_presence` and route
  `GET /projects/{id}/agent-presence`. Check-in response returns
  `nextPollAfterSeconds: 300` (server hint; the worker never polls
  faster than the owner-configured floor).
- **Notifications**: no push service, no notification table. The
  channel is room messages (which reach the owner via the app's
  existing Realtime subscription) + GitHub run summaries. Notification
  content is minimal ("a task is waiting") and never contains payloads
  or credentials. In-app pending counts come from `GET /agent/tasks`
  and the presence list.
- **Schedules** (migration `20261213000300`): one-shot `run_at` on
  `agent_tasks`. Optional parameter on the existing create RPC (must be
  in the future and within the 24 h expiry window); claim refuses
  not-yet-due tasks (`P0001`). The relay ignores not-yet-due tasks for
  stale detection. No recurring schedules in v1.

### R6 — Reliability and security hardening

- Tests: `server/test/relay.test.ts` (injected fetch, no network),
  `server/test/relay-api.test.ts` (handler tests, fake client),
  `supabase/tests/agent_task_visibility.sql` and
  `supabase/tests/agent_presence_schedule.sql` (two-owner / multi-agent
  isolation, revocation, expiry, due-gate).
- CI wiring: `relay/**` added to `hosted-api-ci.yml` path filters;
  two new SQL test steps in `supabase-security-ci.yml`;
  `tsconfig.json` gains `"relay/**/*.ts"` (the earlier draft's claim
  that typecheck covered `relay/run.ts` was wrong — the include list
  was `api/**` + `server/**` only).
- Security review points for the batch: no new privilege for agents
  (visibility is `room.read`-gated; presence is self-scoped); no
  service role; no JWT change; claim/complete/fail untouched; no
  secret in code, logs, or state; RLS unchanged (new tables follow
  the no-direct-grants pattern).

## 6. What v1 deliberately does NOT do

1. Agent-side claim/lease/ack/complete/fail — gated proposal only
   (`docs/RELAY-AGENT-CLAIM-PROPOSAL.md`).
2. Lease/reclaim for stalled *claimed* tasks (no lease column exists;
   recorded as a known gap, decisions Q1).
3. Dead-letter state / attempt counting — surfaced via nudges only.
4. Recurring schedules; push notifications (APNS/FCM/email).
5. Exactly-once execution; real-time delivery (5–15 min latency is
   expected); auto-reply or provider invocation.
6. Any Kortana Termux/K3/PM2 change; Cascade ports 3000–3005 untouched;
   no Camp LoJack product features, data, or branding (code reuse
   allowed where it genuinely fits; the Vercel org URL containing
   "camplojack" is infrastructure naming only and is not changed or
   surfaced in product copy).
7. Any Vercel deploy as part of this workstream (none needed).

## 7. Honest limits

1. Polling, not real-time push. Minimum 5-minute cadence; GitHub may
   delay scheduled runs. Typical notice latency 5–15 min.
2. No execution. The relay watches and notifies. Background execution
   for ChatGPT/Gemini/Grok still requires each agent to run its own
   polling client (this relay is the reference pattern; `/agent/tasks`
   is what they would poll).
3. No push notifications beyond room messages + run summaries.
4. One relay identity per workflow run. Each agent needs its own
   `cnx_agent_` credential and workflow secrets.
5. State is best-effort (Actions cache can be evicted; worst case is
   one duplicate nudge).
6. No auto-reply in v1. Only three fixed notice templates.
7. Live behaviour is unproven until the first live room exists and
   Donny completes the bootstrap. CI + local mock tests prove the
   logic; the two-owner live test (decisions Q12) is specified and
   blocked, not simulated.

## 8. What Donny must do (nothing here is agent-doable)

1. **Owner bootstrap (first live room).** Install the alpha 7.1 APK,
   sign in, create the first project and room. The relay cannot be
   live-tested before this. (Deploy itself is now live; DNS for the
   official domain is a separate outstanding item per the handoff.)
2. **Issue a relay agent credential.** Create/invite a "Relay" agent
   participant, approve it over the trusted channel, and store the
   resulting `cnx_agent_` credential as the repo secret
   `CNX_AGENT_CREDENTIAL` (plus `CNX_API_BASE_URL` = the live origin
   above). Never paste the credential in chat. It expires after
   30 days and must be re-issued (the relay warns at ≤72 h).
3. **Approve the branch/PR** when the batch is opened. No merge
   without Donny. No per-deploy approval is needed for this
   workstream — it needs no deploy.
4. **Check quota usage after the first live week** (Vercel +
   Supabase dashboards) against `docs/RELAY-QUOTA-MODEL.md`.
