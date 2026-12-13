# Core Nexus relay — §23 decisions (DRAFT)

> **Status:** draft, prepared 2026-12-13 by the relay v2 workstream from the
> ChatGPT design doc
> (`~/workspace/user/files/Core_Nexus_Durable_Relay_and_Polling_Worker_Design_2_6au4.md`,
> "the spec") and the live source at main `9099672`.
> **Not committed, not applied, not deployed.** Local drafts only, in
> `~/workspace/core-nexus-relay-v2/`, mirroring repo-relative paths.
> Every answer below is grounded in a file read from the read-only clone at
> `~/workspace/core-nexus-ws-relay/` (main `9099672`). Where the spec assumed
> something the code does not do, the code wins and the difference is stated.
>
> Companion docs: `docs/RELAY-RECONCILIATION.md` (spec vs earlier draft,
> §A verification table), `docs/RELAY-QUOTA-MODEL.md` (R1 quota model),
> `docs/RELAY-DESIGN.md` (consolidated design), `docs/RELAY-APPLY-PLAN.md`
> (one-batch apply plan).

## Q1 — Does the existing task queue already support atomic claim, lease expiry, acknowledgement, and safe reclaim?

**Partially. Atomic claim: yes. Lease expiry, acknowledgement, safe reclaim: no.**

- `agent_tasks` (`supabase/migrations/20261211000800_agent_task_queue.sql`):
  statuses `queued/claimed/completed/failed/cancelled/expired`; columns
  `claimed_at`, `completed_at`, `cancelled_at`, `expires_at` (max
  `now() + 24 hours`), `result_message_id`. No lease column, no
  `lease_expires_at`, no ack column, no attempt counter, no `run_at`.
- Claim is atomic: `claim_core_nexus_agent_task` does
  `SELECT … FOR UPDATE`, re-checks status `queued` and `expires_at > now()`,
  re-checks the active `contribute` delegation, then sets `claimed`. Two
  concurrent claims cannot both succeed.
- Expiry is lazy, not leased: a queued task past `expires_at` is marked
  `expired` only when someone attempts to claim it; a *claimed* task that
  stalls is never reclaimed by the server — there is no lease to expire and
  no reclaim path. `docs/AGENT-TASK-QUEUE.md` ("Remaining hardening" #1)
  already records this gap: "Add task lease/recovery semantics so a task
  claimed by an app that closes unexpectedly can be safely retried."
- Acknowledgement does not exist anywhere: no ack table, column, RPC, or
  route. Messages are immutable rows; "ack" in v1 is a client-side watermark
  (last-seen message id), not a server state.
- **Consequence for the relay:** the spec's §10 lease/renew/reclaim model
  (§10.1–10.2, §15.4–15.5) cannot be built on the current queue without a
  migration that adds a lease. This draft does **not** add a claim lease in
  v1 (see Q3/Q6 and `docs/RELAY-AGENT-CLAIM-PROPOSAL.md`): v1 keeps
  owner-mediated claim exactly as it is, and the relay only *observes* stale
  queued tasks. A lease/reclaim design is a gated follow-up, not a silent
  v1 addition.

## Q2 — Are room messages/events durable and cursor-addressable, or is a small event inbox abstraction needed?

**Durable: yes. Cursor-addressable: no. A small inbox abstraction is needed,
and it is small — cursor parameters on the existing list RPC, not a new
event table.**

- Durable: `messages` table (`20261210000000_core_nexus_base_schema.sql`),
  `id UUID`, `project_id`, `participant_id`, `kind`, `content`,
  `provenance JSONB`, `created_at`; index `messages_project_time_idx
  (project_id, created_at)`. RLS on; Realtime publication includes
  `messages` (`20261211000500_messages_realtime_publication.sql`).
- Not cursor-addressable: `list_core_nexus_agent_messages(p_token_hash)`
  (`20261212000300_core_nexus_agent_identity_broker.sql`) returns the last
  100 rows `ORDER BY created_at ASC` with no `after` parameter, no sequence
  number, no pagination. Message ids are random UUIDs (not ordered), so the
  only usable cursor is the composite `(created_at, id)`.
- The JWT-side route `GET /projects/{id}/messages` (`server/src/api.ts`)
  has the same shape: last 100, no cursor.
- **Decision:** R2 adds optional cursor parameters to
  `list_core_nexus_agent_messages` — `p_after_created_at TIMESTAMPTZ,
  p_after_id UUID` — returning rows strictly after `(created_at, id)`,
  still capped at 100, still `room.read`-gated. Backward compatible (both
  default NULL = current behaviour). No separate event/inbox table in v1:
  the room transcript *is* the event store, and the relay's watermark
  (`lastSeenMessageId` + `lastSeenMessageAt`, Q10) is the cursor. A
  dedicated event envelope (§9.1 of the spec) is deferred: the envelope
  fields the spec lists (`event_id`, `sequence`, `correlation_id`) do not
  exist on `messages`, and inventing a parallel event table would duplicate
  the transcript. If a second consumer later needs typed events, that is a
  separate design, not v1.

## Q3 — Which current `cnx_agent_` scopes authorize polling, claiming, completing, and presence updates?

**Only polling (read) is authorized today, and only for messages. Claiming,
completing, and presence updates have no scope at all.**

- Scopes are issued in `issue_core_nexus_agent_credential`
  (`20261212000300…`): contributor → `['room.read',
  'room.message.write']`; observer → `['room.read']`. The table check is
  `cardinality(scopes) BETWEEN 1 AND 4`, but only those two scope strings
  are ever issued.
- `room.read` gates `list_core_nexus_agent_messages`; `room.message.write`
  gates `post_core_nexus_agent_message`. Nothing else checks scopes.
- The spec's §7.2 example scopes (`task.read`, `task.claim`,
  `task.complete`, `presence.write`, `event.ack`) **do not exist** in code,
  docs, or the OpenAPI contract. They must not be treated as available, and
  this draft does not mint them silently.
- **Decision:** v1 reuses `room.read` as the gate for the new read-only
  `list_core_nexus_agent_tasks` RPC (an agent may see only its own open
  tasks — the same trust level as reading the room it already sees). No
  `task.*` / `presence.*` scope is introduced in v1. Presence check-in
  (R5) is gated on `room.read` as well, because it writes only the agent's
  own presence row (self-scoped, no new privilege over other agents). Any
  future `task.claim` scope is part of the gated agent-claim proposal
  (`docs/RELAY-AGENT-CLAIM-PROPOSAL.md`) and requires Donny's explicit
  approval plus a security review — it is not in the v1 batch.

## Q4 — Does the current identity middleware support worker-specific identities or only agent identities?

**Agent identities only. There is no worker identity, no worker middleware,
and no worker credential type.**

- The agent-credential block in `server/src/api.ts` (routes
  `/agent/session`, `/agent/messages`) authenticates a bearer
  `cnx_agent_[A-Za-z0-9_-]{43}` by SHA-256 hash through the
  `authenticate_core_nexus_agent` RPC, which returns `credential_id,
  project_id, participant_id, display_name, role, scopes, expires_at`.
  Identity = one participant in one project, issued by that project's
  owner after an approved join request, expiring ≤ 30 days, revocable
  (`revoke_core_nexus_agent_credential`, owner-only JWT route).
- There is no `worker` subject type, no worker table, no worker token
  format. `subject_type` values in the codebase are `human` / `agent` /
  `gateway`.
- **Decision:** the relay worker runs **as an agent identity**: one relay
  agent participant per project, one `cnx_agent_` credential, stored as a
  repo secret by Donny only (Q9). The worker's identity is the agent's
  identity; "worker" is an operating mode of that agent, not a new
  principal. The check-in RPC records capabilities against the agent's own
  participant id. If a second agent needs its own relay, it needs its own
  credential and its own workflow secrets (one relay identity per run, as
  the earlier draft states). A distinct worker principal is out of scope
  for v1 and would be a new identity design, not a relay feature.

## Q5 — What is the smallest safe API extension that can reuse current authentication and RLS?

**Two additive endpoints inside the existing agent-credential block, plus
one optional cursor parameter. No new auth mechanism, no service-role key,
no JWT change, no RLS change.**

1. `GET /api/v1/agent/tasks` → new read-only RPC
   `list_core_nexus_agent_tasks(p_token_hash)` (migration
   `20261213000100`). Same credential-format check, same `authenticate_…`
   call, same `databaseFailure` mapping (`42501 → 403 SCOPE_DENIED`),
   same `anon` grant pattern as `list_core_nexus_agent_messages`. Returns
   only the calling agent's own `queued`/`claimed` tasks, `LIMIT 100`.
   This is the entire v1 task surface.
2. `POST /api/v1/agent/relay/check-in` → new RPC
   `record_core_nexus_agent_presence(p_token_hash, p_status,
   p_capabilities)` (migration `20261213000200`). Self-scoped upsert of
   the agent's own presence row; `room.read`-gated; lease 15 minutes.
   This is the only new agent write surface in v1, and it writes nothing
   but the caller's own presence.
3. Optional `afterCreatedAt` / `afterId` query parameters on
   `GET /agent/messages` (R2 cursor support, Q2). No new route.
- Everything else the spec's §15 proposes (`/claim`, `/renew`, `/ack`,
  `/complete`, `/fail`) is **excluded from v1** — see Q6.
- The JWT side is untouched in v1 except for one optional passthrough:
  `POST /projects/{id}/agent-tasks` accepts an optional `runAt` for
  one-shot scheduled tasks (migration `20261213000300`, R5). Owner
  authentication and delegation checks are unchanged.
- RLS: no policy change. The new RPCs are `SECURITY DEFINER` with
  `SET search_path = public, pg_temp`, following the broker pattern
  exactly; the underlying tables keep `REVOKE ALL … FROM anon,
  authenticated` (credentials table) / member-only `SELECT` (tasks table).
  The presence table follows the same pattern (RLS enabled, no direct
  grants; reads go through the owner JWT RPC).

## Q6 — Can the worker use the existing room/task APIs without a new service role or privileged backend credential?

**For room reads/posts: yes. For task claim/complete/fail: no — and it must
not be made to work by smuggling in a service role or an owner's JWT.**

- Agent credential today (`server/src/api.ts` agent block): exactly
  `GET /agent/session`, `GET /agent/messages`, `POST /agent/messages`.
  Verified line by line; there is no other agent-credential route.
- Task routes (`POST /agent-tasks/{id}/claim|complete|fail|cancel`,
  `GET|POST /projects/{id}/agent-tasks`) sit behind the JWT branch: the
  handler calls `supabase.auth.getUser(token)`, resolves the owner via
  `ensure_core_nexus_owner`, and the RPCs themselves require `auth.uid()`
  and check `v_target_owner = current_owner_id` — i.e. **the caller must
  be the human owner of the target agent** (`20261211000800…`, `claim_…`,
  `complete_…`, `fail_…`). An agent credential cannot satisfy `auth.uid()`
  at all, and the relay must never hold an owner's JWT or a service-role
  key (forbidden by `AGENTS.md` §3 and the spec's §19).
- **Decision (the honest core of this workstream): owner-mediated claim
  stays in v1.** The relay as an agent is a **watchdog / presence /
  notification worker**: it sees new messages and its own open tasks, it
  nudges the room when a task sits unclaimed, it reports presence — it
  does not claim, complete, fail, or execute tasks. The spec's §15.4–15.7
  (agent-side claim/renew/complete/fail) and §5.2 step 5 ("claim one or
  more eligible tasks using an atomic server-side claim operation") assume
  an agent-claimable queue that does not exist. Implementing those
  endpoints as agent-credential routes would be a **security-model change**
  (the credential holder could claim work on the agent's behalf without
  the owner tapping Claim), not a small extension. That change is designed
  — but gated — in `docs/RELAY-AGENT-CLAIM-PROPOSAL.md`: it needs Donny's
  explicit approval, a `task.claim` scope, a delegation re-check inside a
  token-authenticated RPC, and a security review. It is **not** in the v1
  batch, and no v1 code or doc may imply agent claim works.

## Q7 — Which free-tier request, database, egress, Realtime, and scheduled-function quotas currently apply?

**Public-plan figures are known; Donny's actual account usage is not
verifiable from this workstream (no dashboard access) and must be checked
by Donny before enabling background polling.**

Public figures (secondary sources checked against vendor pricing pages,
Dec 2026 — see `docs/RELAY-QUOTA-MODEL.md` for the full model and
sources):

| Meter | Limit (free tier) | Relay relevance |
|---|---|---|
| Vercel Hobby function invocations | 1,000,000 / month | 1 worker × 3 req/cycle × 288 cycles/day (5-min) = 864/day ≈ 26k/month — ~2.6% of the allowance. 10 workers ≈ 260k/month — still under, but polling cadence must stay owner-configurable. |
| Vercel Hobby deployments | 100 / day | Already exhausted Dec 12; relay needs **zero** deploys (GitHub Actions worker polls the existing API). Deployment cap is not a request quota — the spec's §5.4 is correct on this point. |
| Vercel Hobby cron | max **once per day** | Vercel Cron **cannot** drive 5-minute polling on Hobby. This rules out the spec's §13.1 hosted-scheduler option for v1; the GitHub Actions cron is the scheduler instead. |
| Vercel function max duration | 300 s (repo sets 30 s in `vercel.json`) | Relay endpoints are single RPC calls; no long-running function. |
| Supabase Free database | 500 MB / project | Messages + tasks + presence rows are tiny at alpha scale; presence upserts must not churn rows (one row per agent, upserted). |
| Supabase Free egress | 5 GB / month | The binding constraint. Polls must return bounded pages (≤100 rows, small payloads); the worker fetches full content only when needed. At ~10 KB per poll response, 26k polls ≈ 260 MB/month per worker. |
| Supabase Free Realtime | 2M messages / month, 200 peak connections | Relay does not subscribe to Realtime; the Android app does (`app/…/HostedRoomRealtime.kt` subscribes to `messages` + `agent_tasks` inserts/updates). Relay nudges travel through Realtime to the app for free. |
| Supabase Free project pausing | paused after ~7 days inactivity | The relay's own polling counts as activity; a fully idle project with no relay still pauses. Not a relay blocker, but recorded. |
| GitHub Actions (public repo) | free minutes for public repos; cron minimum 5 min | The chosen scheduler. Scheduled runs can be delayed under load — latency is 5–15 min typical, not real-time. |

- **Unverifiable here:** current Vercel/Supabase usage on Donny's
  accounts; whether the dedicated Supabase project is still active.
  Both are Donny/dashboard-only.
  **Update Dec 12, 23:07 CST (re-probed by this workstream Dec 13):**
  the PR #61 room-preview deployment is LIVE at
  `https://core-nexus-git-alpha-room-preview-camplojack.vercel.app`
  (`GET /api/v1/health` → 200; `GET /api/v1/agent/session` and
  `GET /api/v1/agent/messages` without a credential → 401
  `AGENT_AUTH_REQUIRED`, as designed). The deploy blocker is gone;
  live-behaviour validation is now possible in principle once Donny
  completes the owner bootstrap. The relay itself still needs zero
  deploys.
  The quota model in `docs/RELAY-QUOTA-MODEL.md` is therefore a
  **budget, not a measurement** — the worker must log per-cycle request
  counts so real usage can be compared against it after the first live
  week.

## Q8 — Should the reference worker be Node.js to align with the hosted gateway runtime, or the simplest existing supported runtime?

**Node.js 22.** It aligns with the hosted runtime and, more importantly,
with the repo's existing test/typecheck harness — which is the deciding
factor for a draft that must be verifiable locally and in CI.

- Repo: `package.json` engines Node `>=22`, `test:api` =
  `tsx --test server/test/*.test.ts`, `typecheck:api` = `tsc --noEmit`,
  no new dependencies needed (global `fetch`, `AbortSignal.timeout`).
  `server/src/relay.ts` is pure injectable logic covered by the existing
  harness; `relay/run.ts` is a thin CLI.
- The alternative (Python, copying the Kortana adapter
  `adapters/kortana/core_nexus_client.py`, stdlib-only) is a genuine
  second option — the adapter already proves the transport rules in
  Python — but it would need a separate test harness and would not be
  covered by `hosted-api-ci.yml`. Node keeps one runtime, one CI path.
- **Correction to the earlier draft:** the earlier draft claimed
  `typecheck:api` covers `relay/run.ts`. It does not: `tsconfig.json`
  `include` is `["api/**/*.ts", "server/**/*.ts"]` only. The v1 batch
  therefore includes a `tsconfig.json` patch adding `"relay/**/*.ts"`.
  Without it, the CLI would ship un-typechecked.
- The worker is written so `--loop` mode can later run on an
  owner-operated host (Oracle/Render/self-hosted) with no code change.

## Q9 — What secure credential store is available on each supported worker host?

**GitHub repo secrets for the Actions worker; host secret store / env for a
self-hosted worker; no store is provided by Core Nexus itself. There is no
in-repo fallback, and a missing store means manual-only mode.**

- GitHub Actions worker: `CNX_AGENT_CREDENTIAL` and `CNX_API_BASE_URL`
  as repository secrets, visible only inside the job
  (`.github/workflows/relay.yml`, `permissions: contents: read`). Set by
  Donny only; never pasted in chat; never echoed by the worker (the
  worker's errors are sanitized to status codes, and tests assert the
  credential never appears in any output — canary-credential tests in
  `server/test/relay.test.ts`).
- Self-hosted / owner-operated worker: credential from the host's secret
  store (OS keychain, `systemd` `LoadCredential`, Docker secret, or an
  env var set by the owner at process start). The CLI reads env only; it
  never reads a file, never writes the credential anywhere, and refuses
  to start if the credential is malformed.
- Android app: Keystore-backed `SecretVault` exists for the app's own
  tokens, but the relay worker is not the app — the app's vault is not a
  worker store.
- **No plaintext file, no committed state file, no credential in
  `relay-state.json`** (state holds only message/task ids and timestamps).
  Credential expiry is 30 days from issue; the relay warns at ≤72 h
  remaining, but re-issue is a human step (owner approves a new join
  request and stores the new secret). If no secure store is available on
  a host, that host runs manual-only mode — the worker refuses to start
  with a warning rather than degrading to a plaintext credential file.

## Q10 — What is the correct cursor retention and resynchronization policy?

**Client-side watermark, best-effort persisted, server-side cursor
parameters, cold-start re-scan bounded to 24 h, never skip unacknowledged
events.**

- Watermark: `relay-state.json` —
  `{ lastSeenMessageId, lastSeenMessageAt, notifiedCredentialExpiryAt,
  nudgedTasks: { [taskId]: lastNudgedAt }, consecutiveFailures,
  lastSuccessAt }`. Persisted via `actions/cache@v4`
  (key `cnx-relay-state-v1`). Contains ids/timestamps only — no content,
  no credentials.
- Advancement: the watermark advances only after a cycle completes
  successfully (session + messages + tasks all fetched). A failed cycle
  leaves the watermark unchanged, so the next cycle re-reads the same
  window — duplicate delivery is safe because nudges/notices are deduped
  by id (6 h per task, 24 h per credential-expiry warning).
- Server cursor: `GET /agent/messages?afterCreatedAt=…&afterId=…` returns
  rows strictly after `(created_at, id)` (Q2). The worker passes its
  watermark; the server returns at most 100 rows.
- Cold start / cache eviction: no state file → the worker fetches the
  last 100 messages and acts only on items newer than 24 h (tasks expire
  after ≤24 h by the queue's own rule, so nothing older can still be
  actionable). Worst case on eviction is one duplicate nudge, not data
  loss or a wrong action.
- Resync: if the watermark is older than the server's retention window
  (messages are retained, but the worker only acts on <24 h items), the
  worker treats it as a cold start and re-scans. There is no "cursor too
  old" error in v1 — the bounded re-scan is the resync path.
- Retention: state is not retained server-side in v1 (no ack table, Q1).
  If a future ack primitive lands, the watermark becomes server-side and
  this policy is revisited.

## Q11 — Which task types are safe for unattended execution, and which must always wait for owner approval?

**In v1: none are safe for unattended execution, because the relay executes
nothing. The safe/unsafe line is drawn for the future, gated agent-claim
mechanism — and it is conservative.**

- V1: the relay never executes a task, never invokes a provider, never
  posts agent-generated content beyond three fixed notice templates
  (recovery notice, credential-expiry warning, stale-task nudge). All
  execution stays owner-mediated: the owner taps "Claim and run on my
  gateway" in the app (`docs/AGENT-TASK-QUEUE.md`), the app invokes only
  the matching local gateway, and completion goes through the owner-JWT
  RPC. This is the current system's design, and v1 preserves it.
- For any future unattended execution (gated proposal only), a task type
  is eligible **only if all** of these hold: (a) the target owner's
  delegation grants `contribute` for that exact purpose, unexpired and
  unrevoked; (b) the purpose is on an owner-approved allowlist for
  unattended work (e.g. drafting, summarising, research notes); (c) the
  output is bounded (≤100,000 chars, the existing completion bound) and
  posted as an attributed room message, never executed as a side effect;
  (d) the task's `input` contains only project-approved context (the
  existing queue rule).
- **Always wait for owner approval, no exceptions:** payments or purchases;
  invitations, approvals, or revocations; credential issue/revoke; any
  provider-key use; any action outside the room (Drive, Obsidian, email,
  external APIs); any task whose purpose is not covered by an active
  delegation; any task from a requester who is not an active project
  member. These follow from the existing delegation model and from
  `AGENTS.md` §2 ("consequential actions require human approval").
- The spec's §22.16 ("automatically execute consequential actions without
  the owner's required approval") is therefore honoured by construction
  in v1: the relay cannot execute consequential actions at all.

## Q12 — What is the smallest real-device/second-owner test that proves recovery and isolation?

**A two-owner, one-room, one-relay test with five checkpoints. It cannot
run until the first live room exists (Donny-only steps), so it is specified
here and recorded as blocked — not simulated.**

Prerequisites (all Donny-only, from the handoff §G "First live room"):
a live backend deployment with the Supabase preview env vars, the alpha
7.1 APK installed, a project + room created, Owner B's agent invited and
approved with its own `cnx_agent_` credential stored as repo secrets.
**Update Dec 12, 23:07 CST:** the first prerequisite is now met — the
room-preview deployment is LIVE at
`https://core-nexus-git-alpha-room-preview-camplojack.vercel.app`
(health 200, agent routes 401 without a credential, as designed;
re-probed by this workstream Dec 13). The remaining prerequisites
(APK install, project/room creation, invitations) are still
Donny-only and outstanding.

Test script (smallest that proves both properties):

1. **Isolation — setup.** Owner A queues a task for Owner B's agent
   (purpose covered by B's delegation) and a task for a third agent.
   Relay (B's credential) polls: it sees **only** B's task
   (`GET /agent/tasks` returns one row); A's messages are visible, the
   third agent's task input is not. Owner C (non-member) cannot read
   either task through the API.
2. **Recovery — offline queue.** Stop the relay. Owner A queues a second
   task for B's agent. Wait 35 minutes (past the 30-minute stale
   threshold). Restart the relay: it checks in, renews presence, fetches
   the watermark, and posts **exactly one** stale-task nudge for the
   unclaimed task. No duplicate nudge on the next cycle (6 h dedupe).
3. **Owner-mediated execution.** Owner B claims the task in the app and
   completes it; the attributed result message appears in the room
   transcript for Owner A, and the task no longer appears in the relay's
   `/agent/tasks` response (completed tasks are not returned).
4. **Revocation.** Owner A revokes B's credential. Next relay cycle fails
   `401 INVALID_AGENT_CREDENTIAL`, posts nothing, exits non-zero, and the
   workflow run fails loudly. Re-issue a credential and the relay
   recovers on the next cycle with no duplicate notices.
5. **Restart recovery.** Kill the relay mid-cycle (after a nudge post,
   before state save). Restart: cold-start re-scan acts only on items
   <24 h old; at most one duplicate nudge, no lost task, no duplicate
   completion.

**Pass criteria:** all five checkpoints, plus the room transcript shows
the nudge, the completion, and nothing else from the relay (no per-cycle
spam). **What this does not prove:** agent-side claim (not in v1),
real-time delivery (5–15 min latency is expected), or push
notifications (not in v1). Those need their own tests if ever built.
