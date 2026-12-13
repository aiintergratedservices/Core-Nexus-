# Core Nexus relay — R1 quota model (DRAFT)

> Draft, 2026-12-13. Local draft only. Companion to
> `docs/RELAY-DECISIONS.md` Q7. All limits below are **public-plan
> figures**; Donny's actual account usage was not verifiable from this
> workstream (no Vercel/Supabase dashboard access) and must be checked
> by Donny before background polling is enabled.

## 1. Public-plan limits used

Sources: vendor pricing pages as summarised by secondary checks dated
Dec 2026 (Vercel pricing/docs; Supabase pricing/docs). Plan pages change;
re-check them at apply time. GitHub Actions public-repo minutes are free
under GitHub's public-repository terms; confirm in repo Settings → Actions
if ever in doubt.

| Meter | Free-tier limit | Source of the number |
|---|---|---|
| Vercel Hobby function invocations | 1,000,000 / month | Vercel pricing (Hobby) |
| Vercel Hobby deployments | 100 / day | Vercel pricing; **update Dec 12, 23:07 CST: the PR #61 room-preview deployment is LIVE** (re-probed Dec 13) — the cap exhaustion recorded Dec 12 no longer blocks this workstream, which needs zero deploys anyway |
| Vercel Hobby cron | max once per day, to the hour | Vercel Hobby plan docs — **rules out Vercel Cron as the 5-min scheduler** |
| Vercel function max duration | 300 s (repo `vercel.json` sets 30 s for `api/v1/[...path].ts`) | `vercel.json` (live source) |
| Vercel Fast Data Transfer | 100 GB / month; Fast Origin Transfer 10 GB / month | Vercel pricing |
| Supabase Free database | 500 MB / project | Supabase pricing |
| Supabase Free egress | 5 GB / month (+ 5 GB cached) | Supabase pricing |
| Supabase Free Realtime | 2,000,000 messages / month; 200 peak connections | Supabase pricing |
| Supabase Free API requests | unlimited (egress is the meter) | Supabase pricing |
| Supabase Free project pausing | paused after ~7 days inactivity | Supabase docs |
| GitHub Actions cron | minimum interval 5 min; scheduled runs may be delayed under load | GitHub docs (public repo: free minutes) |

## 2. Poll-volume model (one relay agent)

One Actions cycle makes at most 3 API calls: `GET /agent/session`,
`GET /agent/messages` (with cursor), `GET /agent/tasks`. A nudge or
notice adds 1 `POST /agent/messages` each, only on transitions (bounded:
at most one stale-task nudge per task per 6 h, one credential warning per
24 h).

| Workers | Cadence | Cycles/day/worker | Requests/day | Requests/month (≈30 d) | Share of 1M Vercel invocations |
|---|---|---|---|---|---|
| 1 | 5 min | 288 | 864 | ~26,000 | 2.6% |
| 1 | 5 min + notices | 288 | ~870 | ~26,000 | 2.6% |
| 5 | 5 min | 288 | 4,320 | ~130,000 | 13% |
| 10 | 5 min | 288 | 8,640 | ~260,000 | 26% |
| 1 | 1 min (self-hosted `--loop` only) | 1,440 | 4,320 | ~130,000 | 13% |

Notes:

- The 30-second cadence in spec §5.3 is **not** modelled: it is
  unreachable on the Actions scheduler (5-min minimum) and unnecessary
  in v1 (no agent-held lease needs a fast heartbeat).
- Function execution time per relay call is a single Supabase RPC round
  trip (tens of ms of function CPU); the binding Vercel meter at this
  scale is invocations, not CPU hours (4 CPU-hours/month Hobby).
- The spec's §6.3 example (10 workers × 30 s = 9,600 requests/day) is
  arithmetically correct for that cadence but does not describe the v1
  deployment: at 5 min the same 10 workers make 8,640 requests/day.

## 3. Egress model (the binding constraint)

Supabase egress counts every byte the API returns. Worst case per poll:
100 messages × ~1 KB + 100 tasks × ~0.5 KB ≈ 150 KB — but the worker
uses a cursor, so a steady-state poll returns only new rows (typically
0–5). Budget conservatively at 10 KB average per poll response:

| Workers | Polls/month | Egress/month at 10 KB/poll | Share of 5 GB |
|---|---|---|---|
| 1 | ~8,640 | ~86 MB | 1.7% |
| 5 | ~43,200 | ~432 MB | 8.6% |
| 10 | ~86,400 | ~864 MB | 17% |

Mitigations already in the design: cursor-based incremental fetch (no
full re-read per poll); `LIMIT 100` caps; 512 KB response cap in the
worker; bounded batches; no Realtime subscription from the worker
(Realtime is the Android app's channel, and relay nudges ride it for
free). If egress ever approaches the budget, the owner-configurable
floor (default 5 min, idle backoff to 15 min) is the control — the
worker never polls faster than configured.

## 4. Database model

- Rows: one `core_nexus_agent_presence` row per relay agent (upserted,
  never appended); `agent_tasks` rows already exist; `messages` rows
  grow by at most a few notices per day per relay (transition-only).
  At alpha scale the relay adds <1 MB/month to the 500 MB database.
- Connections: the hosted API uses the Supabase JS client per request
  (no persistent pool from the worker); the worker makes ≤3 short
  requests per cycle. No connection-exhaustion risk at this cadence.
- Realtime: the relay makes zero Realtime connections. The 200-peak
  connection budget belongs to app clients.

## 5. What must be measured after go-live (Donny-only)

- Vercel dashboard: function invocations and data transfer for the
  `core-nexus` project, weekly for the first month.
- Supabase dashboard: database size, egress, Realtime messages for
  project `alycfvfvxdswcvunpubm`.
- GitHub Actions: relay workflow run duration and cache-hit rate for
  `cnx-relay-state-v1` (evictions cause at most one duplicate nudge).
- The worker logs per-cycle request counts in the Actions run summary so
  these numbers can be compared with this model. If any meter exceeds
  50% of its free allowance, the cadence floor is raised before any
  additional relay agent is onboarded.
