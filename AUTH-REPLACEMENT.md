# Core Nexus auth + backend replacement (Supabase-free)

**Status:** design + drafted code, for review. Nothing here is pushed,
merged, deployed, or applied to any database. Drafts live in this
directory (`~/workspace/core-nexus-auth-fix/`).

**Direction (Donny, Dec 12, 2026, 23:37 CST):** forget Supabase altogether.
No custom-SMTP patch, no Supabase Auth at all. Design a Supabase-free auth
+ backend replacement.

**Business intent (Donny, Dec 12, 2026, 23:38 CST):** he intends to market
Core Nexus broad-scale and eventually charge for it. The $0 constraint is
for NOW. This design leaves the paid-tier door open (plan field on
accounts, usage metering) without building billing or any payment
integration. The paid tier is also the path past the free-tier ceilings
named below.

## 1. Why — the problem in one paragraph

Supabase's built-in email sender allows **2 auth emails per hour for the
whole project**, and only delivers to project team members. The current
sign-in flow is email-OTP-only, so every sign-in burns the shared
allowance — Donny hit it on his first evening. But the email cap is only
the symptom. Supabase Free also caps at 50,000 monthly active users, a
500 MB database, 5 GB egress, and 200 concurrent Realtime connections.
Patching the sender (custom SMTP) would raise the email cap and still
leave every other ceiling in place, on a vendor whose free tier was never
built for this shape. The replacement removes Supabase from the path
entirely: Core Nexus owns its auth, its data, and its sessions.

## 2. Scale model (Donny's correction, 23:37 CST)

Hundreds of thousands of users **in total**, each using the app a normal
amount — a few sign-ins, not heavy per-person usage. The problem is the
shared project-wide cap against a large user base, not any one person
hammering it. Aggregate load = total users x small per-user volume.

Design model used for all math below:

| Assumption | Value |
|---|---|
| Registered users | 200,000 |
| Monthly active users (25% active) | 50,000 |
| Sign-ins per active user / month | 4 |
| Messages posted per active user / month | 20 |
| API reads per active user / month | 100 |
| Task actions per active user / month | 5 |
| New projects / month | 2,500 |
| Password resets requested | 1% of MAU / month |

Aggregates per month at that model:

| Aggregate | Volume | Email cost if email were used |
|---|---|---|
| Sign-ins | 200,000 | 200,000 emails — dead on arrival for any free sender |
| Messages | 1,000,000 (~500 MB at ~500 B each) | — |
| API requests | ~5,000,000+ | — |
| Password resets | 500 (~17/day) | Fits Gmail SMTP (500/day); fits Resend (100/day) |
| Signups (if spread over a year) | ~16,700/month (~550/day) | Exceeds Gmail (500/day) and Resend (100/day) |

The conclusion that falls out of the table: **routine sign-in must send
zero emails, and signup must not require email verification.** The only
email left in the system is the rare password reset, and even that has a
zero-email path (recovery codes).

## 3. Decision summary

| Decision | Choice | Why |
|---|---|---|
| Auth | Core Nexus's own password auth in the API (Argon2id + JWT) | Zero emails for sign-in at any user count; no vendor auth to cap or bill |
| Google OAuth | Optional later, NOT the core | Needs a Google Cloud project; Donny's GCP signup was denied Dec 7, 2026 — do not assume it works |
| Data store | **Neon** (serverless Postgres) | Real Postgres: the 12 migrations port nearly verbatim; reachable from Vercel over TLS; no card for Free; pay-as-you-go past free with no monthly minimum |
| Alternate store | Turso (libSQL/SQLite) | Bigger free row/storage allowances, but a SQLite port of Postgres SQL + Supabase is acquiring Turso (announced Oct 2, 2026) — the vendor being left is buying the alternate |
| Long-term $0 home | Self-hosted Postgres on Oracle Always Free VM | 200 GB storage, no per-unit billing — but blocked today (Oracle signup needs a card hold Donny's $0 cards cannot pass) and the API would have to move off Vercel to reach it |
| Realtime | Polling with cursor-based catch-up | No free push channel survives this scale; Supabase Realtime capped at 200 concurrent connections |
| RLS | Re-implemented in the API layer | The API is the only DB client; membership checks become explicit code, not policies |
| Agent identities (`cnx_agent_` tokens) | Unchanged | They never used Supabase Auth; hashed tokens + RPCs port as-is |

## 4. Auth design (the core)

### 4.1 Accounts and sessions

New tables in `server/src/schema.sql`:

- **accounts** — `id` (UUID, the auth subject), `email` (CITEXT unique,
  the login handle), `password_hash` (Argon2id), `plan` (default
  `'free'`), `status`, `email_verified_at` (NULL by design — see 4.3),
  `failed_signin_attempts`, `locked_until`, timestamps.
- **account_sessions** — one row per login chain: `token_hash` (SHA-256
  of the refresh token; the raw token is never stored), `family_id`,
  `replaced_by`, `expires_at`, `revoked_at`.
- **recovery_codes** — 10 single-use codes per account, SHA-256 hashed.
  Shown once at signup. The only $0 reset path that never touches email.
- **password_resets** — email reset tokens (1-hour expiry). Only used
  when an SMTP sender is configured.
- **plan_limits** — per-plan caps (see section 5).
- **usage_events** — metering hooks (see section 5).

`owners.auth_subject` is now the Core Nexus account id (UUID as text).
Migrated users keep their Supabase auth UUID, so every owner-scoped row
(projects, invitations, memberships) keeps working.

### 4.2 Sign-in flow (zero emails)

- **Signup** `POST /auth/signup` — email + password (min 10 chars, max
  128). No verification email. Returns a session **and the 10 recovery
  codes, shown once**. The app must display the codes before anything
  else.
- **Sign-in** `POST /auth/signin` — email + password. Returns a
  15-minute HS256 access token (JWT, `jose`) + a 30-day rotating refresh
  token. Wrong password: identical response whether or not the account
  exists (plus a dummy Argon2 verify to keep timing even). 5 failures
  lock the account for 15 minutes (durable, in the DB).
- **Refresh** `POST /auth/refresh` — rotates the refresh token on every
  use. Presenting an already-replaced token means replay: every session
  for that account is revoked.
- **Sign-out** `POST /auth/signout` — revokes the refresh token.
- **Change password** `POST /auth/change-password` — verifies the current
  password, sets the new hash, revokes all sessions.
- **Recover with code** `POST /auth/recover` — email + recovery code +
  new password. The code is single-use. Zero emails.
- **Email reset (optional)** `POST /auth/request-reset` + `POST
  /auth/reset` — only works when the owner configured an SMTP sender.
  Without one, request-reset answers honestly that email reset is
  unavailable and the user must use a recovery code. Responses never
  reveal whether an email has an account.

Password hashing: **Argon2id**, memory 19 MiB, iterations 2, lanes 1
(OWASP first-choice parameters). JWT: HS256 via `jose`, secret
`AUTH_JWT_SECRET` (32+ random bytes, set by the owner in the Vercel
dashboard — never in chat, never in code). Rate limiting: per-IP buckets
in the API (best-effort per serverless instance) + the durable DB lockout
above.

### 4.3 Signup needs no email verification — the honest options

At the design model, email verification for signup is unaffordable on
$0: ~550 verification emails/day exceeds Gmail SMTP (500/day) and is
5x Resend Free (100/day). The design therefore ships **no email
verification for signup**. The options, in order:

1. **No verification (chosen).** The account is created immediately;
   the email is a login handle, not a verified identity. Abuse is
   bounded because Core Nexus is invitation-gated: an account alone can
   do nothing — projects, rooms, and agent access all require an
   owner-issued invitation, and invitations are addressed by user ID
   (the UUID), not by email. Email squatting (registering someone
   else's address) gains the squatter nothing: no email is ever sent to
   that address, and the address owner loses nothing.
2. **Google OAuth signup (later).** Zero emails, and Google has already
   verified the address. Blocked until/unless Donny's GCP signup clears
   (denied Dec 7, 2026) — a Google Cloud project is required to create
   the OAuth client. Not on the critical path.
3. **Email verification via a paid sender (later).** Amazon SES
   à la carte is $0.10 per 1,000 emails: 100,000 signup emails cost
   $10/month. This is the cheapest honest paid step, and it needs an
   AWS account with a card on file — which Donny does not have today.

### 4.4 Email senders at this scale (verified numbers)

| Sender | Free allowance | At the design model | Verdict |
|---|---|---|---|
| Supabase built-in | 2/hour, team-only | Fails on day one | The thing being left |
| Gmail SMTP | ~500 recipients/day (~15,000/month) | Covers resets to ~750k MAU; fails signups (550/day) and OTP sign-in (6,700/day) | Best $0 sender for **resets only**; needs 2FA + a 16-char app password |
| Resend Free | 100/day, 3,000/month | Covers resets to ~300k MAU; fails signups | Works for resets; tighter than Gmail |
| SendGrid | No permanent free plan — 60-day trial only, then $19.95/month | Not a $0 path at all | Ruled out |
| Amazon SES à la carte | $0.10 per 1,000 (no free tier for new accounts; sandbox 200/day until production access) | 100k emails = $10/month | The paid path past $0 for email; needs an AWS account + card |

### 4.5 Google OAuth — optional later, with the risk flagged

- OAuth would be implemented in the API (authorization-code exchange +
  ID-token verification), not via any vendor's auth service.
- It needs a Google Cloud OAuth client (client ID + secret), which
  needs a Google Cloud project. **Donny's GCP signup was denied on
  Dec 7, 2026.** Until/unless Google clears it, OAuth cannot be set
  up. Do not plan around it.
- If it ever clears, OAuth signup is the zero-email way to get verified
  emails — but password auth remains the core, so the app works with or
  without it.

## 5. The paid-tier door (no billing built)

Donny intends to charge eventually. This design leaves the door open
without building billing or any payment integration:

- **`accounts.plan`** — TEXT, default `'free'`, CHECK
  `('free','pro','team')`. Every access token carries the plan as a
  claim, so the API always knows the caller's tier.
- **`plan_limits`** — one row per plan: max projects per account, max
  members per project, message retention days, max API requests per
  minute. Free row is the $0 contract (5 projects, 50 members, 90-day
  retention, 60 req/min). Pro/team rows are initial values, not
  promises. Raising a tier later means updating rows, not shipping code.
- **Enforcement points** — `getPlanLimits()` + `countProjectsForOwner()`
  in `server/src/db.ts`; the project-create endpoint checks the caller's
  plan before inserting. Retention pruning reads
  `message_retention_days`.
- **`usage_events`** — one row per metered action (project created,
  message posted, task created, gateway invocation), written
  fire-and-forget by `recordUsage()` (a metering failure never fails the
  user's request). This is the table a future billing system reads.
  Nothing bills from it yet — deliberate.

## 6. Data layer evaluation

Verified numbers (vendor pricing/docs pages, checked Nov–Dec 2026;
see section 13 for what was and was not verified).

| | Neon Free (recommended) | Turso Free (alternate) | Self-hosted Postgres on Oracle Always Free (long-term) |
|---|---|---|---|
| Engine | Real Postgres | libSQL (SQLite fork) | Real Postgres |
| Storage | 1 GB/project, 20 GB account total | 5 GB total | 200 GB |
| Compute/read-write budget | 100 CU-hours/project/month, autoscale to 2 CU, scale-to-zero after 5 min idle | 500M rows read, 10M rows written/month | 2 OCPU / 12 GB RAM total (whole VM) |
| Egress | 5 GB/project/month | 3 GB syncs/month | 10 TB/month |
| Card required | No | No | **Yes — blocked today** (Oracle needs a $1–2 hold; Donny's $0 cards cannot pass it) |
| Migration port | 12 migrations port nearly verbatim (Postgres is Postgres; drop RLS/policies/publication) | Full rewrite: no `gen_random_uuid()` default (use `randomblob()`/text ids), no jsonb type, no SECURITY DEFINER functions, no RLS — the 28 RPCs become API code | Same SQL as Neon |
| Reachable from Vercel | Yes, public TLS endpoint | Yes, HTTP API | **No, not directly** — Vercel serverless cannot join Tailscale; Postgres would need a public port (TLS + strong password + firewall) or the API moves onto the VM too |
| First wall at the design model | Compute: 0.25 CU always-on needs ~182 CU-hours/month > 100. Works while usage is bursty (scale-to-zero); breaks under steady 24/7 load. Storage second: 1 GB fills in ~2 months of messages | Storage: 5 GB fills in ~10 months of messages. Rows budget is generous (500M reads vs ~50M used) | None on $0 until the VM itself is full; the wall is ops burden + the Oracle signup block |
| Paid path | Launch, pay-as-you-go: $0.106/CU-hour, $0.35/GB-month, no monthly minimum. Always-on 0.25 CU ≈ $19/month | Developer $5.99/month (9 GB, 2.5B reads, 25M writes) | No paid step while inside Always Free; beyond it, Oracle paid |
| Strategic risk | None known | **Supabase is acquiring Turso** (announced Oct 2, 2026) — the vendor being left is buying the alternate; long-term plan lineup is open | Oracle can reclaim idle Always Free resources after 7 days of inactivity |

**Recommendation: Neon.** The deciding factor is not the free allowance
(Turso's is bigger on paper) but the port: the schema is Postgres through
and through — `gen_random_uuid()` defaults, `jsonb` columns, 28 SECURITY
DEFINER functions, array columns. On Neon those move across with a
mechanical transform (section 9). On Turso they become a rewrite of the
whole authorization layer, plus the acquisition risk. Neon Free carries
the project through the alpha/beta phase; Launch pay-as-you-go is the
first paid step and needs no monthly minimum.

## 7. What changes where

**Server (`server/src/`, Node >= 22, Vercel):**
- Remove `@supabase/supabase-js`. Add `pg`, `jose`, `argon2`
  (see `server/package.json` in this directory).
- New files: `auth.ts` (hashing/JWT/codes/rate limit),
  `auth-routes.ts` (the `/auth/*` handlers), `db.ts` (pool, actor
  checks, plan limits, usage metering).
- `api.ts`: replace the Supabase client with the `pg` pool; replace
  `supabase.auth.getUser(token)` with `verifyAccessToken()`; pass the
  verified account id as `p_actor_auth_subject` to every RPC; replace
  direct PostgREST queries with parameterized SQL + `requireProjectMember`
  / `requireProjectOwner` checks; add `?after=` cursor params to GET
  messages and GET agent-tasks (for polling); mount `/auth/*` before the
  bearer-token gate. Agent endpoints (`cnx_agent_` tokens) are unchanged
  in shape — only the client underneath changes.
- Env vars (owner sets in the Vercel dashboard, never in chat):
  `DATABASE_URL` (Neon pooled connection string),
  `AUTH_JWT_SECRET` (32+ random bytes, generated by the owner),
  `ALLOW_SUPABASE_MIGRATION` (`true` only during the cutover window),
  `SUPABASE_URL` (only while the migration bridge is enabled),
  `APP_RESET_URL` (only if email resets are configured).
  Remove: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` /
  `SUPABASE_ANON_KEY` after cutover.

**Android app:**
- Delete the Supabase dependency (`auth-kt`, `realtime-kt`) and
  `HostedSupabase.kt`. New: `CnxAuthRepository.kt` in this directory —
  email/password signup/sign-in, token refresh, recovery-code reset,
  Keystore AES-GCM token storage (same pattern as the old session
  manager, new prefs name). The sign-in screen gains password fields,
  a "create account" mode, a "forgot password / use a recovery code"
  path, and drops the OTP code fields (kept only as a fallback if the
  server ever re-enables them — it does not).
- `HostedApiClient.kt`: delete `supabaseRpc()` and all direct PostgREST
  calls; token source becomes `CnxAuthRepository.currentAccessToken()`;
  on 401, refresh once and retry. `BuildConfig.SUPABASE_URL` /
  `SUPABASE_PUBLISHABLE_KEY` are deleted from the build.
- `HostedRoomRealtime.kt`: replaced by `RoomPoller.kt` in this
  directory (30-second poll while the room screen is open, 60 seconds
  backgrounded, immediate refresh on user action). Same `Flow<Unit>`
  shape, so the screen change is a one-line swap.
- No manifest changes for the core design (no OAuth deep link needed
  until/unless Google OAuth is added later).

**No change:** the agent identity broker (`cnx_agent_` tokens), the
gateway contract, the Python SDK, the ChatGPT Action contract (it calls
the same `/api/v1/*` paths), or any Kortana system.

## 8. Migration plan

Data volume today is tiny (alpha: a handful of users, a few projects),
so this is an afternoon's export/import, not a big-bang migration.
Order matters — cut over the backend first, the app second.

1. **Stand up Neon (Donny, dashboard).** Create a Neon account and
   project (no card). Copy the pooled connection string into the
   Vercel dashboard as `DATABASE_URL` himself. Generate
   `AUTH_JWT_SECRET` himself (32+ random bytes) and put it in Vercel
   himself.
2. **Apply `server/src/schema.sql`, then `server/src/rpc-functions.sql`, to Neon.** Fresh database. Run the
   API test suite (`server/test/auth.test.ts` + the ported API tests).
3. **Export from Supabase.** `pg_dump` of the `public` schema only
   (data + structure). `auth.users` is NOT exported — there are no
   passwords to carry over (OTP users never had one). What matters is
   `owners.auth_subject`: those UUIDs are the join key, and they ARE in
   the public tables.
4. **Transform.** Strip RLS policies, the realtime publication, and
   `auth.*` references. Rewrite the 28 RPCs per section 9.
   Import into Neon.
5. **Deploy the new API to Vercel** (same project/origin, new code, new
   env vars). The old Supabase-backed API stays reachable at its old
   origin as the rollback target.
6. **User cutover (one-time bridge).** While the Supabase project is
   still live, each existing user opens the new app build and taps
   "Move my account": the app sends its still-valid Supabase JWT +
   a new password to `POST /auth/migrate`, which verifies the JWT
   against Supabase's JWKS and creates the Core Nexus account with the
   SAME id as the Supabase auth UUID. Owners, invitations, and
   memberships survive untouched. Users who miss the window reset via
   a recovery code flow arranged with the owner (there is no password
   to recover — the account simply gets a password set by the owner
   after identity is confirmed out of band).
7. **Cutover.** Set `ALLOW_SUPABASE_MIGRATION=false` and remove the
   bridge. New APK ships (password sign-in + polling). Keep the
   Supabase project read-only for 30 days as the rollback source, then
   delete it.
8. **Rollback (if the new backend fails):** point the app's API origin
   back at the Supabase-backed deployment. Supabase data is untouched
   until deletion, so rollback is a config flip, not a restore.

## 9. RLS and RPCs — what happens to them

**RLS (32 policies): not ported.** Their predicates become API-layer
checks in `server/src/db.ts` (`isProjectMember`, `isProjectOwner`)
applied to the direct table queries in `api.ts` (projects, messages,
project_memberships, delegations, agent_tasks, voice_sessions,
voice_consents, project_invitations). The RPCs already enforce
membership internally, so the policies were defense-in-depth on those
paths; the direct queries are the ones that must gain explicit checks.
The API is the only database client, on a single least-privilege role.

**RPCs (32 functions): ported with a mechanical transform** (transform
documented in `server/src/rpc-port-pattern.sql`; full ported set in
`server/src/rpc-functions.sql`):
1. Add `p_actor_auth_subject TEXT` as the first parameter.
2. Replace `auth.uid()::text` with `p_actor_auth_subject`.
3. Keep `SECURITY DEFINER` + `SET search_path = public, pg_temp`.
4. The API passes the verified JWT subject on every call.

Functions that never used `auth.uid()` — notably
`authenticate_core_nexus_agent` — are unchanged.

One deliberate deviation: `ensure_core_nexus_participant` lost its
`auth.jwt()` name/email display-name fallback (`auth.jwt()` is
Supabase-only and does not exist in plain Postgres; the API supplies
the display name, so the fallback is `'Member'`). See
`server/src/rpc-functions.sql`.

## 10. Realtime -> polling

Supabase Realtime is gone with Supabase. Its replacement is polling
with cursor-based catch-up (the same shape the durable relay design
already uses):

- New API params: `GET /projects/{id}/messages?after=<message-id>` and
  `GET /projects/{id}/agent-tasks?after=<task-id>`, oldest-first,
  limit 100. Backward compatible (no `after` = first page).
- App: `RoomPoller` (drafted in this directory). 30-second interval
  while the room screen is open, 60 seconds backgrounded, immediate
  refresh after the user posts or acts.
- Polling budget at the design model: 50k MAU x 10 open-room
  minutes/month x 2 polls/minute = ~1M polls/month — exactly Vercel
  Hobby's 1M-invocation cap on its own. Polling is therefore a tuning
  knob, not a promise: lengthen the interval, poll only while the room
  screen is open, and batch messages+tasks into one call. If the app
  grows past this, the API moves off Vercel (Oracle VM) before anything
  else changes — the API is plain Node, it can run anywhere.

## 11. Ceilings and the path past each

| Ceiling | When it bites at the design model | $0 mitigation | Paid path (later) |
|---|---|---|---|
| Neon compute 100 CU-hours/month | Steady 24/7 load: 0.25 CU always-on needs ~182 CU-hours | Scale-to-zero (idle gaps); keep queries indexed and short | Launch $0.106/CU-hour (~$19/month always-on 0.25 CU) |
| Neon storage 1 GB/project | ~2 months of messages | 90-day retention pruning (plan_limits); archive old rooms | Launch $0.35/GB-month |
| Neon egress 5 GB/month | API responses are small JSON; not the first wall | Response size caps already in the API (100 KB bodies, 100-row pages) | Launch, egress overage |
| Turso storage 5 GB (if chosen instead) | ~10 months of messages | Same retention pruning | Developer $5.99/month (9 GB) |
| Vercel invocations 1M/month | ~10–20k MAU (polling + reads) | Longer poll interval; fetch-on-activity; batch calls | Pro (paid) or move the API to the Oracle VM |
| Vercel bandwidth 100 GB/month | Not the first wall (JSON is small) | — | Pro or move the API |
| Vercel Hobby non-commercial clause | The moment Core Nexus takes payments or runs ads, Hobby is disallowed regardless of volume | — | Pro, or self-host the API |
| Vercel 30-day lockout on exceeding a limit | Any limit breach freezes that feature for 30 days | Watch usage; keep headroom | Pro, or self-host |
| Gmail SMTP 500/day (resets only) | ~750k MAU at 1% resets/month | Recovery codes (zero email) | Amazon SES $0.10/1,000 |
| Supabase (being left) 50k MAU / 500 MB / 200 Realtime / 2 emails/hour | Already exceeded by the model on four axes | — | — (this is why we are leaving) |
| Oracle VM (long-term home) | Signup blocked on the card hold | — | — (blocked until the card issue clears) |

## 12. What Donny must do himself

Dashboard steps only — no code, no credentials in chat, ever:

1. **Neon account + project** (neon.com): create the account (no
   card), create a project + database, copy the **pooled**
   connection string into the Vercel dashboard as `DATABASE_URL`
   himself.
2. **JWT secret:** generate 32+ random bytes himself (e.g.
   `openssl rand -hex 32` on his own machine) and put it in the
   Vercel dashboard as `AUTH_JWT_SECRET` himself.
3. **(Optional, only if he wants email password resets):** a Gmail
   app password (Google Account -> Security -> 2-Step Verification ->
   App passwords) entered into the Vercel dashboard as the SMTP
   credential himself. Without this, resets work by recovery code
   only — which is the complete $0 path.
4. **(Blocked, do not attempt):** Google Cloud OAuth client. GCP
   signup was denied Dec 7, 2026. Do not try to create the OAuth
   client until/unless Google clears the signup.
5. **After the code ships:** install the new APK, sign in with
   email + password, tap "Move my account" while his Supabase
   session is still valid (or set a password with the owner flow).

## 13. What still needs approval before anything moves

- **This design itself** — Donny's go-ahead on the Neon choice and the
  no-email-verification signup.
- **Pushing the drafts** (branch + PR) — nothing here is pushed.
- **Applying the schema to Neon** — Donny creates the Neon project
  himself (section 12); the schema is applied after he says so.
- **The cutover** (section 8, step 6–7) — a separate explicit approval,
  including the date the Supabase project is deleted.
- **Merging anything to `main`** — separate explicit approval, as always.
- **No billing, no payment provider, no prices** are set by this design.
  The pro/team rows in `plan_limits` are placeholders for a future
  decision, not a price list.

## 14. Verification notes (what was checked, what was not)

**Verified by reading the live repo (main `9099672`, clone
`~/workspace/core-nexus-patch-work`):** the 12 migrations, 17 tables,
32 RPC functions, 32 RLS policies, the `owners.auth_subject` join key,
`gen_random_uuid()` defaults, `jsonb` columns, the API's two auth paths
(Supabase JWT via `getUser`, `cnx_agent_` tokens via hashed RPC), the
app's OTP-only sign-in screen, the Realtime subscription on `messages`
and `agent_tasks`, and the `supabaseRpc()` direct-PostgREST calls in
`HostedApiClient`.

**Verified by web search (vendor pricing/docs pages, checked Nov–Dec
2026):** Supabase Free limits (50k MAU, 500 MB DB, 1 GB storage,
5 GB egress, 200 Realtime connections, 2 auth emails/hour, team-only
delivery); Neon Free (100 projects, 100 CU-hours/project/month,
1 GB storage/project, 20 GB account total, 5 GB egress, autoscale to
2 CU, scale-to-zero after 5 min; Launch $0.106/CU-hour,
$0.35/GB-month); Turso Free (100 databases, 5 GB storage, 500M rows
read, 10M rows written/month; Developer $5.99/month) and the Supabase
acquisition of Turso (announced Oct 2, 2026); Gmail SMTP (~500
recipients/day, app password + 2FA); Resend Free (100/day,
3,000/month); SendGrid (no permanent free plan — 60-day trial only,
then $19.95/month); Amazon SES à la carte ($0.10/1,000, Essentials
default $0.16/1,000, sandbox 200/day); Vercel Hobby (100 GB transfer,
1M invocations, 4 CPU-hours, 100 deploys/day, non-commercial only,
30-day wait on exceeding a limit).

**Not verified in this pass:** the exact Supabase JWKS URL path used
by the migration bridge (flagged in `auth-routes.ts` — confirm against
Supabase docs at build time); the precise `argon2` / `jose` / `pg`
package versions to pin (draft `package.json` uses established major
ranges — confirm latest at install time); Neon cold-start latency
under the app's polling pattern; whether the `argon2` native module
builds cleanly in the Vercel Node runtime (fallback noted in the doc:
`bcryptjs` pure-JS if the native build fails in CI); the exact Gmail
app-password setup flow on Donny's account (2FA state unknown).
The drafted code is **not compiled or tested** — no Gradle/Node build
was run here; CI runs the tests when the branch is pushed.

## 15. Files in this directory

| File | What it is |
|---|---|
| `AUTH-REPLACEMENT.md` | This design |
| `server/src/schema.sql` | Full replacement schema (17 ported tables + accounts, sessions, recovery codes, password resets, plan limits, usage events) |
| `server/src/auth.ts` | Argon2id hashing, JWT issue/verify, recovery codes, rate limiter |
| `server/src/auth-routes.ts` | `/auth/*` handlers: signup, signin, refresh, signout, change-password, recover-by-code, request/reset password, Supabase migration bridge |
| `server/src/db.ts` | `pg` pool, actor checks (RLS replacement), plan limits, usage metering |
| `server/src/rpc-port-pattern.sql` | The mechanical transform for porting the RPCs (the full ported set lives in `server/src/rpc-functions.sql`) |
| `server/src/rpc-functions.sql` | All 32 ported RPC function definitions (apply after `schema.sql`) |
| `server/test/auth.test.ts` | Tests for the auth core (no DB needed) |
| `server/package.json` | Dependency swap: drop `@supabase/supabase-js`, add `pg`, `jose`, `argon2` |
| `app/src/main/java/com/corenexus/mobile/data/CnxAuthRepository.kt` | Android auth repository (replaces `HostedSupabase.kt`) |
| `app/src/main/java/com/corenexus/mobile/data/RoomPoller.kt` | Polling replacement for `HostedRoomRealtime` |
