# Core Nexus relay — reconciliation: new spec vs earlier draft (DRAFT)

> **Status:** draft, 2026-12-13. Local draft only; not committed.
> Spec = ChatGPT design doc
> (`Core_Nexus_Durable_Relay_and_Polling_Worker_Design_2_6au4.md`).
> Earlier draft = `~/workspace/core-nexus-relay/RELAY-DESIGN-DRAFT.md`
> (Dec 13 ~04:50 UTC). Live source = main `9099672`, read-only clone
> `~/workspace/core-nexus-ws-relay/`.

## A. §3 verification — spec assumptions vs live source

| Spec §3 assumption | Live source | Verdict |
|---|---|---|
| Vercel-hosted Node.js API routes | `api/v1/[...path].ts` + `api/v1/dispatch.ts` (rewrite via `vercel.json`, `__cnx_internal_route`), `server/src/api.ts` (789 lines), `maxDuration: 30` in `vercel.json` | **Confirmed.** |
| Supabase Auth + dedicated non-production project | `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY`/`SUPABASE_ANON_KEY`, JWT branch in `api.ts`; project `alycfvfvxdswcvunpubm` per handoff (live DB state not re-verified here) | **Confirmed in code; live state unverified.** |
| DB access via public key + caller JWT, with RLS | JWT branch calls `supabase.auth.getUser(token)` then `ensure_core_nexus_owner`; RLS policies + owner-checked RPCs in all 12 migrations | **Confirmed.** |
| Existing project and room APIs | `GET/POST /projects`, `GET/POST /projects/{id}/messages`, members, invitations, delegations in `api.ts` | **Confirmed.** Note: there is no separate "room" resource — a room is a project; messages are project-scoped. The spec's "room" language maps to `project_id` everywhere. |
| Owner-mediated hosted task queue | `agent_tasks` + 5 RPCs in `20261211000800_agent_task_queue.sql`; `docs/AGENT-TASK-QUEUE.md` | **Confirmed.** See §B — the "owner-mediated" qualifier is load-bearing. |
| Agent identity broker issuing hashed, expiring, revocable `cnx_agent_` credentials | `20261212000300_core_nexus_agent_identity_broker.sql`: SHA-256 `token_hash`, ≤30-day expiry, `revoke_core_nexus_agent_credential`, scopes `room.read` / `room.message.write` | **Confirmed.** |
| Scoped agent permissions such as room read and message write | Exactly those two scopes, nothing else (see decisions Q3) | **Confirmed, and narrower than the spec's §7.2 examples.** |
| Outbound-only Kortana room adapter | `adapters/kortana/core_nexus_client.py`: stdlib-only, HTTPS-origin only, no redirects, 15 s timeout, 512 KB cap, sanitized errors | **Confirmed.** Default origin still points at the deleted alpha 7 preview origin (handoff §D.4) — the relay must not copy that URL. |
| Existing provider adapters and local orchestration | Gateway contract, `AiProvider` adapters, `Orchestrator.runSingle/runMany` on main | **Confirmed** (not re-read line by line in this run; per handoff §B). |
| ChatGPT Action contract, not a background worker | `integrations/chatgpt/core-nexus-agent-room.openapi.yaml` (+ setup guide); servers URL points at the deleted alpha 7 preview origin | **Confirmed**, with the same dead-URL caveat as the Kortana adapter. |
| Vercel Hobby daily deployment cap exceeded at audit time | Recorded in handoff §D.1; **update Dec 12, 23:07 CST: the PR #61 room-preview deployment is LIVE** at `https://core-nexus-git-alpha-room-preview-camplojack.vercel.app` (health 200, agent routes 401 without credential, as designed; re-probed Dec 13). Deploy blocker gone; no deploys are needed for this workstream either way. | **Superseded by live deployment.** |
| Task queue supports atomic claim, lease expiry, acknowledgement, safe reclaim (implied by §10/§15) | Atomic claim yes; lease/ack/reclaim **no** (decisions Q1) | **Differs — see §B.** |
| Room messages/events are cursor-addressable (implied by §9.3, §15.2) | Last-100, no cursor param, no sequence (decisions Q2) | **Differs — small extension needed, drafted in R2.** |
| Agent credential can claim/complete tasks (implied by §15.4–15.7, §5.2 step 5) | Agent credential can only `GET /agent/session`, `GET /agent/messages`, `POST /agent/messages` (decisions Q6) | **Differs — the central conflict, see §B.** |
| Presence/availability leases exist ( §8) | No presence table, RPC, or route; no lease concept anywhere in the repo | **Missing — new in R5, drafted as a self-scoped RPC.** |
| Scheduled tasks exist (§13) | No `run_at`/`not_before` column, no scheduler, no cron in `vercel.json`; `docs/AGENT-TASK-QUEUE.md` lists notifications + background polling as "remaining hardening" | **Missing — new in R5 as an optional `run_at` on the existing queue.** |
| Notification intents exist (§14) | No notification table/route; only room messages + Android Realtime subscription (`HostedRoomRealtime.kt`: `messages` + `agent_tasks` inserts/updates) | **Missing as a table; not added in v1 — intents are derived from tasks + messages (decisions Q12/R5).** |
| Realtime config exists | `messages` + `agent_tasks` in `supabase_realtime` publication (migrations `20261211000500`, `20261211000800`); Android subscribes | **Confirmed.** |
| Free-tier quotas as assumed in §6 | Public-plan figures verified by web search Dec 13 (see `RELAY-QUOTA-MODEL.md`); account usage unverifiable | **Partially verified; usage is Donny-only.** One correction: Vercel Hobby cron is once/day max, so §13.1's hosted scheduler cannot do 5-minute polling. |

## B. The central conflict: agent-side claim vs owner-mediated claim

**Spec position (§5.2 step 5, §10, §15.4–15.7):** the worker claims tasks
with "an atomic server-side claim operation", renews leases, completes or
fails tasks — all as the agent, using its `cnx_agent_` credential (with
example scopes `task.claim`, `task.complete`).

**Earlier-draft position (§3, §5):** an agent credential can only read/post
room messages; all five task RPCs require the owner's Supabase JWT by
design; the relay as an agent is a watchdog/presence/notification worker,
not an executor; the only new DB surface is a read-only task-visibility
RPC.

**Live source (decisive):** the earlier draft is right about what exists
today.

- `claim_core_nexus_agent_task`, `complete_core_nexus_agent_task`,
  `fail_core_nexus_agent_task`, `cancel_core_nexus_agent_task` each begin
  `IF auth.uid() IS NULL THEN RAISE … 42501` and then require
  `v_target_owner = nexus_private.current_owner_id()` — the caller must
  be the human owner of the target agent
  (`20261211000800_agent_task_queue.sql`).
- The agent-credential block in `server/src/api.ts` handles exactly three
  routes; the JWT branch is unreachable with an agent credential (it calls
  `supabase.auth.getUser(token)` on the agent token, which is not a
  Supabase JWT).
- The scopes the spec's §7.2 lists for claiming (`task.claim` etc.) do not
  exist anywhere in the repo.

**Resolution (adopted for v1):** owner-mediated claim stays. The relay is
a watchdog/presence/notification worker in v1. The spec's claim/lease/ack
flow is **not** implemented as agent-credential endpoints, because doing so
would silently change the authorization model: a bearer credential held by
a worker would gain the power to claim work on the agent's behalf without
the owner tapping Claim — the exact step the queue design deliberately
keeps human. The gated alternative is designed separately in
`docs/RELAY-AGENT-CLAIM-PROPOSAL.md` (new `task.claim` scope, token-
authenticated claim RPC with delegation re-check, Donny approval +
security review required). It is **not** part of the v1 batch, and v1 docs
must not imply agent claim works.

**What the spec gets right that the earlier draft underplayed:** the
spec's lease/reclaim analysis (§10–§11) correctly identifies a real gap —
a claimed task that stalls is never reclaimed today, and there is no ack
primitive. The earlier draft noted the gap only implicitly (by scoping
the relay to observation). The v2 design records the gap explicitly
(decisions Q1) and puts lease/reclaim in the gated proposal rather than
pretending v1 closes it.

## C. What agrees

| Area | Agreement |
|---|---|
| Pull-first, no always-on server, no Vercel Daemons, no paid compute | Both docs; spec §5/§22, draft §4. V1 implements exactly this. |
| Durable state lives in the hosted store; workers are replaceable | Spec §4.1, draft §2/§5.4. |
| Manual + foreground modes are first-class fallbacks | Spec §16 modes A/B, draft §4 (manual relay as the fallback that exists today). |
| Reuse the identity broker; no second identity mechanism; no secrets in code/logs/messages | Spec §7/§19/§25, draft §2/§5.3. V1 follows this. |
| Read-only task visibility is the one small additive DB change | Spec §15.3 (fetch pending tasks) and draft §5.1 agree in substance; v2 implements it as `list_core_nexus_agent_tasks`. |
| Transport rules copied from the Kortana adapter (HTTPS origin only, no redirects, 15 s timeout, 512 KB cap, sanitized errors) | Spec §19, draft §5.3. V1 `server/src/relay.ts` implements them. |
| At-least-once delivery, idempotent processing, no exactly-once promise | Spec §9.2, draft §5.3 step 7 / §7.5. |
| Presence as an expiring lease; no false online indicator | Spec §8, draft §5.3 step 6 (transitions only). V1 adds the server-side presence row the draft lacked (R5). |
| Notifications are hints, content-minimal, never the source of truth | Spec §14, draft §7.3. |
| $0 budget; no Vercel deploy needed for the relay | Both. V1 validation is local + CI only. |
| Tests before any claim of "works"; distinguish implementation / tests / CI / live / device evidence | Spec §20, draft §6, and `AGENTS.md` §5. V1 test files are drafted; live/device tests are recorded as blocked. |
| GitHub Actions scheduled workflow as the $0 scheduler | Draft §4 (chosen); spec §13.1/§16 leaves the scheduler open but requires quota verification — the verification (decisions Q7) rules out Vercel Cron on Hobby (once/day max) and selects Actions. |
| One-shot scheduled tasks before recurring schedules | Spec §13.2, draft §5.6 (deferred digest). V1: one-shot `run_at` only; no recurrence. |

## D. What conflicts (and how v2 resolves each)

| # | Conflict | Resolution in v2 |
|---|---|---|
| 1 | Agent-side claim/lease/ack/complete (§15.4–15.7, §5.2 step 5) vs owner-mediated claim only (draft §3) | **Draft wins for v1; spec deferred.** Owner-mediated claim stays; relay is a watchdog. Agent claim is a separate gated proposal, not in the v1 batch. |
| 2 | Spec §15 proposes nine new endpoints; draft proposes one route + one RPC | **Draft wins for v1, extended by one.** V1 adds `GET /agent/tasks` and `POST /agent/relay/check-in` only. The other seven endpoints are not built; §15.8 (pause/resume) is handled by revocation + workflow disable, not a new endpoint. |
| 3 | Spec scopes `task.read/task.claim/task.complete/presence.write/event.ack` (§7.2) vs the two scopes that exist | **Neither invented nor silently added.** V1 gates visibility + check-in on existing `room.read`. New scopes only in the gated proposal. |
| 4 | Spec §8 presence leases as a server concept vs draft's "presence visible in Actions run log" only | **Spec wins in substance, draft wins on minimalism.** V1 adds a minimal server-side presence row + check-in RPC (R5) so the app/owner can see last-seen — the draft's log-only presence was too weak for the spec's §18 owner controls. No per-cycle heartbeat spam: check-in renews a 15-min lease; room notices only on transitions. |
| 5 | Spec §13 scheduled tasks as durable records with `run_at` vs draft's "the cron schedule itself is the scheduler" | **Both, split by phase.** The 5-min Actions cron is the v1 scheduler (draft). One-shot `run_at` on `agent_tasks` (spec) is added in R5 as an optional column + due-gate in claim, because without it a "scheduled" task is just a queued task. Recurring schedules: neither — deferred. |
| 6 | Spec §9.1 versioned event envelope vs draft's "the room transcript is the event store" | **Draft wins for v1.** No parallel event table; cursor params on the existing list RPC (Q2). Envelope deferred to a future design if a second consumer needs typed events. |
| 7 | Spec §11 dead-letter state vs draft's silence | **Spec wins.** The queue has `failed` but no dead-letter concept and no attempt counter. V1 does not add a dead-letter table; instead the relay surfaces repeatedly-failed/stale tasks via nudges, and the gated proposal adds attempt counting. Recorded as a known limit in the design doc. |
| 8 | Spec §15.1 check-in returns `next_poll_after_seconds` vs draft's fixed 5-min cron | **Compromise.** The check-in response returns `nextPollAfterSeconds` (server hint: 300 s default, longer when idle/degraded) and the Actions cron stays at 5 min; a future `--loop` worker honours the hint. The hint is advisory; the worker never polls faster than the owner-configured floor. |
| 9 | Spec §6.3 polling budget (30 s example) vs draft's 5-min Actions minimum | **Draft wins on cadence.** GitHub Actions cron minimum is 5 min; a 30 s cadence is impossible on the chosen $0 scheduler. The 5–15 s active-task cadence in spec §5.3 applies only to a future self-hosted `--loop` worker with a lease to renew — and v1 has no agent-held lease to renew, so it does not apply. |

## E. What the earlier draft already covered (v2 reuses, does not redo)

- Source verification of the broker, queue, agent routes, Realtime, CI
  wiring, and the Kortana adapter transport rules (draft §2).
- The read-only `list_core_nexus_agent_tasks` RPC, verbatim in substance
  (migration `20261213000100`, carried into v2 unchanged except the
  addition of `run_at` in the later migration).
- `GET /agent/tasks` in the agent-credential block of `api.ts`.
- `server/src/relay.ts` pure injectable logic + `relay/run.ts` CLI
  (`--once` / `--loop`), config validation, retry classification,
  watermark/dedupe state, transition-only notices, stale-task threshold
  30 min, credential-expiry warning ≤72 h, 6 h nudge dedupe, 24 h
  warning dedupe.
- `relay-state.json` via `actions/cache@v4`, cold-start rules.
- `.github/workflows/relay.yml` (5-min cron, `workflow_dispatch`,
  `concurrency: group: nexus-relay, cancel-in-progress: false`).
- Test plan: `server/test/relay.test.ts` (injected fetch), api handler
  tests, `supabase/tests/agent_task_visibility.sql`, CI wiring.
- Honest limits (§7) and Donny-only steps (§8).

## F. What the earlier draft missed or got wrong (v2 corrects)

1. **`typecheck:api` does not cover `relay/run.ts`.** `tsconfig.json`
   `include` is `["api/**/*.ts", "server/**/*.ts"]`. The draft's §6.4
   claim is wrong. V2 adds a `tsconfig.json` patch
   (`"relay/**/*.ts"`) and verifies it in the local validation step.
2. **Presence was log-only.** The draft left presence visible only in
   Actions run logs. The spec's §8/§18 require owner-visible
   availability; v2 adds the presence table + check-in RPC (R5) and a
   JWT-side presence list RPC for owners.
3. **No cursor support.** The draft's watermark diffing assumed the last
   100 messages are enough; it did not address cursoring. V2 adds
   optional cursor parameters to `list_core_nexus_agent_messages` (R2).
4. **No scheduled-task support.** The draft deferred scheduling to "the
   cron itself". V2 adds one-shot `run_at` (R5) with a due-gate in claim.
5. **No dead-letter / attempt accounting.** Still not fully solved in v1
   (see §D.7), but now recorded as a known limit with the gated proposal
   as the path, rather than unmentioned.
6. **Migration number 20261213000100 was proposed without a
   collision check.** V2 verified: no file with that number exists on
   main (latest is `20261212000300`) or in the other workstream clones
   checked; the number is still free as far as can be verified locally,
   but the apply plan requires re-confirming at apply time, since other
   in-flight branches claim `20261212000400` (peer critique, file exists
   on `feat/peer-critique-synthesis`) and `20261212000500` (Phase 2
   durable-run draft, claimed in docs, no file seen).

## G. What is still missing (after v2)

- Agent-side claim/lease/ack/complete: gated proposal only (needs Donny
  + security review).
- Dead-letter state and attempt counting: designed in the gated proposal,
  not implemented.
- Recurring schedules: not designed beyond one-shot `run_at`.
- Push notifications (APNS/FCM/email): deliberately not built; room
  messages + Realtime are the channel.
- Android pending-work indicators: specified in the design doc (R3) but
  no Kotlin drafted in this run — the app change is a separate,
  device-tested step.
- Live verification of everything: blocked on the deploy cap + first
  live room + Donny-only steps (handoff §D/G). CI + local mock tests
  are the only verification v2 can claim.
- Quota measurement: the model is a budget; real usage must be measured
  from Vercel/Supabase dashboards after the first live week (Donny-only).
