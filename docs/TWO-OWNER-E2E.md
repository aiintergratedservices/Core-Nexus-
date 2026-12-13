# Two-owner permission and isolation — end-to-end tests

**Status (2026-12-13 ~05:00 UTC, branch `test/two-owner-e2e`, unmerged):**
SQL-level and API-level tests are written and wired into CI. Live execution
against the deployed backend is **BLOCKED on a deploy**: no live backend
serves the collaboration API with a configured database (see the handoff
report `~/workspace/core-nexus-handoff-report.md` §A/§D), and per Donny's
hard constraint of Dec 12, 2026 22:47 CST no Vercel deploy — preview,
redeploy, or deploy attempt of any kind — may be triggered without Donny's
explicit approval for that specific deploy. All validation stays local
(builds, unit tests) and in CI. Nothing in this workstream deploys, logs in,
or writes to a live database.

Blueprint: Master Product Blueprint §24–§27 (identity and authentication,
permission model, security requirements, transparency) and §46 Phase 1
acceptance — *"One owner cannot access another owner's private project data."*

## What the tests cover

One continuous scenario — owner A vs owner B, plus outsider C — across:

| Area | Cases |
|---|---|
| Project/room/message access | B sees the shared project and its transcript; B sees zero rows of A's private project, messages, delegations, gateways, voice sessions/consents, audit events; A sees zero rows of B's private project; C sees nothing at all |
| Invitation flows | B cannot accept an invitation addressed to C; B cannot create/revoke/list/review invitations or join requests in A's project; only the project owner approves; approval admits only the selected identity |
| Credential scoping | Each `cnx_agent_` credential lists/posts only in its own project; observer credential is read-only; guessed hash authenticates to nothing; only the owning project owner can revoke; revocation is immediate; credential hashes and invitation hashes are not directly readable |
| Realtime visibility | `messages` and `agent_tasks` membership in the `supabase_realtime` publication is asserted where the publication exists (CI: skipped — see below); live subscription check is in the live-run procedure |
| Task lifecycle | Outsider/requester cannot claim/complete/fail another owner's task; only the target agent owner claims/completes/fails; only requester/target owner/project owner cancels; only the target owner checkpoints a claimed task; requester can read the checkpoint, outsider cannot |
| Negative cases | Guessed project/invitation/task UUIDs behave exactly like another owner's real IDs (no rows, no acceptance, `P0002` on claim); cross-owner writes are denied (`42501`) or change zero rows (RLS-filtered UPDATE/DELETE); anon role cannot bootstrap an owner or read tables directly |

## Files

- `supabase/tests/two_owner_isolation.sql` — the SQL scenario above, in the
  existing psql style (`BEGIN` … `ROLLBACK`, `\gset` + `\if` PASS/FAIL
  checks, `DO` blocks expecting `insufficient_privilege` / `raise_exception`
  / `P0002`). Runs in `supabase-security-ci.yml` after the identity-broker
  tests, against the isolated postgres:16 service with the same auth shim
  as the other SQL tests. No test data persists.
- `server/test/two-owner.test.ts` — API-level tests with the mocked
  Supabase client (same harness as `server/test/api.test.ts`), picked up
  automatically by `npm run test:api` (`server/test/*.test.ts`). Proves
  what the HTTP layer guarantees before the database is involved: inserts
  stamp the RPC owner id (never a client-supplied owner); owner-checked
  actions forward only URL ids; agent routes accept no project id from the
  caller; every `42501` maps to a sanitized `403 SCOPE_DENIED`; guessed,
  revoked, malformed, and wrong-kind credentials are rejected before any
  room data is touched; non-UUID path ids never reach the database.

## How to run

```sh
npm install --no-audit --no-fund
npm run typecheck:api
npm run test:api        # includes server/test/two-owner.test.ts
```

SQL tests cannot run on this VM (no `psql`, no Docker); they run in the
`supabase-security-ci` GitHub workflow on push/PR paths touching
`supabase/**`. A syntax check of the SQL file is done with `pglast`
(see handoff entry) where available; the workflow run is the authority.

## Live-run procedure (blocked on the deploy)

Run only after a preview deployment is live **with Donny's explicit
approval for that specific deploy**, with the dedicated non-production
Supabase project attached, and after the smoke test (`GET /api/v1/health`
→ 200, `GET /api/v1/agent/session` without a credential → 401).

Setup (Donny-only steps are marked; nobody else can do them):

1. **Donny:** install the alpha APK, sign in as owner A, create project
   "Private A" and project "Shared AB". Invite a second account (owner B)
   to "Shared AB" only; B signs in, accepts, creates project "Private B".
2. **Donny (A):** create a room invitation for "Shared AB", share the code
   with B's agent out of band; approve B's agent join request; privately
   deliver the one-time `cnx_agent_` credential. Do the same for an
   observer invitation and a second agent for "Private B" (owner B).
3. Run the API checks below twice — once with A's JWT/credential, once
   with B's — and confirm the expected result each time. Use `curl` with
   the deployed origin; never paste a JWT or `cnx_agent_` credential into
   a shared log, chat, or commit. Expected results mirror the SQL test:
   - `GET /api/v1/projects` as B lists "Shared AB" and "Private B", never
     "Private A". `GET /api/v1/projects/<private-a-id>/messages` as B
     returns `200` with an empty list (RLS hides existence; it must not
     return 403 or 404), and a POST message there returns `403
     SCOPE_DENIED`.
   - `GET /api/v1/agent/messages` with A's credential returns only
     "Shared AB" messages; with B's private credential only "Private B"
     messages. Posting with the observer credential returns `401` or
     `403`. A guessed credential (`cnx_agent_` + 43 random characters)
     returns `401 INVALID_AGENT_CREDENTIAL`.
   - `POST /api/v1/agent-tasks/<task-id>/claim` as the requester returns
     `403 SCOPE_DENIED`; as the target owner it succeeds.
   - Revoke B's private credential (owner B, `POST
     /api/v1/projects/<id>/agent-credentials/<id>/revoke`); the next
     `GET /api/v1/agent/session` with it returns `401`.
4. Realtime check: open a Supabase Realtime subscription to
   `messages` and `agent_tasks` as B. Post a message in "Shared AB" (B
   sees the event) and in "Private A" (B sees no event); queue a task in
   "Shared AB" (B sees the event). This is the one check the isolated CI
   database cannot do — the publication exists only in Supabase.
5. Cleanup: revoke both test credentials, reject/remove test memberships,
   and delete the test projects from the non-production Supabase project.
   Record the deployment URL, commit SHA, and every result in
   `docs/SESSION-HANDOFF.md`.

## Database linter warnings — verdicts (code-reviewed, no behavior changed)

### 4 × RLS `auth_rls_initplan` performance warnings — intentional, performance-only

Exactly four policies call `auth.uid()` directly, so Postgres re-evaluates
it per row instead of once per query (initplan):

| Policy | Expression |
|---|---|
| `owners_select_self` (`20261211000100`) | `USING (auth_subject = auth.uid()::text)` |
| `owners_insert_self` (`20261211000100`) | `WITH CHECK (auth_subject = auth.uid()::text)` |
| `invitations_select_inviter_or_invitee` (`20261211000100`) | `OR invitee_auth_subject = auth.uid()::text` |
| `invitations_insert_project_owner` (`20261211000100`) | `AND invitee_auth_subject <> auth.uid()::text` |

Verdict: correctness is unaffected — `auth.uid()` is `STABLE` and cheap,
and every other policy already routes through the `STABLE`
`nexus_private.current_owner_id()` / `is_project_*` helpers, which is why
there are exactly four warnings and not more. On alpha-scale tables the
cost is negligible. The fix, if wanted later, is a reviewed migration
wrapping each call as `(select auth.uid())`; it changes no security
behavior and was deliberately **not** folded into this test workstream, so
the RLS surface stays untouched while the tests land.

### 11 × `SECURITY DEFINER` function warnings — intentional, reviewed

The handoff's count of 11 was the state at the 9-migration checkpoint
(9 functions in `20261211000100` + `ensure_core_nexus_participant` +
`revoke_core_nexus_delegation`). The current tree has **32 distinct**
`SECURITY DEFINER` functions (33 definitions — `register_core_nexus_
gateway_participant` is redefined once by `20261211000700` — plus one
mention in a code comment). Every one was checked in code:

- **All 32 set `SET search_path = public, pg_temp`** (verified by scan;
  none missing), so the classic search-path hijack the linter warns about
  does not apply.
- **Every public RPC checks its caller first**: authenticated RPCs require
  `auth.uid()` non-null plus an owner/project/delegation check before any
  write (`ensure_core_nexus_owner`, `is_project_owner`,
  `is_project_member`, delegation purpose/expiry/revocation); the five
  `anon`-granted RPCs (`redeem_core_nexus_agent_invitation`,
  `authenticate_core_nexus_agent`, `list/post_core_nexus_agent_message`)
  are gated by the invitation code hash or the credential hash, which is
  the only authentication an agent without a Supabase account has.
- **Grants are narrow**: owner RPCs are `REVOKE ALL … FROM PUBLIC, anon`
  + `GRANT EXECUTE … TO authenticated`; agent RPCs are `anon`-only or
  `authenticated`-only as the design requires; the helper functions in
  `nexus_private` only read through `current_owner_id()`.
- **Sensitive tables are not directly readable**: `REVOKE ALL` with no
  grant on `core_nexus_agent_credentials`, `project_room_invitations`,
  and `project_room_join_requests` — the two-owner SQL test asserts a
  `42501` on direct reads of all three.

Verdict: intentional, no change. The linter flag is a standing reminder
that `SECURITY DEFINER` runs as the function owner, not a finding of a
hole; the runtime tests in this workstream are the evidence. Two
hardening items already recorded in the handoff remain open and are **not**
fixed here: public pairing still needs automated abuse throttling, and
proof-of-possession beyond out-of-band identity confirmation is still
needed before the room is treated as production-safe.
