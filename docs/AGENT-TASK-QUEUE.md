# Shared-room agent task queue

## Purpose

Allow people in a shared Core Nexus project to request work from another owner's personal agent without transferring ownership of that agent, sharing its private memories, or moving its provider credentials to a central server.

## Trust boundaries

- A task requester must be an authenticated human participant in the project.
- A target must be an active `agent` or `gateway` project participant.
- The target participant's own owner must have an unexpired, unrevoked `contribute` delegation for the exact task purpose.
- Task input is visible to project members and must contain only project-approved context.
- The target owner claims and executes the task on their own device using their saved gateway connection.
- Gateway bearer tokens and provider API keys remain in the target owner's local vault.
- The database rechecks owner identity, project membership, task state, expiry, and active delegation at claim and completion.
- Completion atomically inserts a message with `kind='agent'` under the target participant and marks the task completed.
- Failure records accept only a bounded machine-readable code, never raw exception text.

## Data and API

Migration: `supabase/migrations/20261211000800_agent_task_queue.sql`

- `agent_tasks`: project-visible task state and bounded prompt; no gateway credentials.
- `create_core_nexus_agent_task`: requester and exact-purpose delegation checks.
- `claim_core_nexus_agent_task`: target-owner-only atomic claim.
- `complete_core_nexus_agent_task`: target-owner-only completion plus attributed message in one transaction.
- `fail_core_nexus_agent_task`: target-owner-only failure code.
- `cancel_core_nexus_agent_task`: requester, target owner, or project owner cancellation.
- `list_core_nexus_project_agent_grants`: safe purpose/action/expiry metadata only; excludes consent receipts, data references, provider allowlists, and owner IDs.

HTTP routes:
- `GET /api/v1/me`
- `GET /api/v1/projects/{projectId}/agent-grants`
- `GET|POST /api/v1/projects/{projectId}/agent-tasks`
- `POST /api/v1/agent-tasks/{taskId}/claim`
- `POST /api/v1/agent-tasks/{taskId}/complete`
- `POST /api/v1/agent-tasks/{taskId}/fail`
- `POST /api/v1/agent-tasks/{taskId}/cancel`

Android clients subscribe to `messages` and `agent_tasks` changes. The task owner explicitly taps **Claim and run on my gateway**; the app invokes only the matching local gateway, then posts the result through the completion RPC.

## Verification

- `server/test/api.test.ts`: participant bootstrap, grant metadata, task list/create/complete/failure validation.
- `supabase/tests/agent_task_queue.sql`: cross-owner delegation, non-owner grant visibility, owner-only claim/complete, message attribution, and revocation.
- `.github/workflows/hosted-api-ci.yml`: TypeScript typecheck and API tests.
- `.github/workflows/supabase-security-ci.yml`: applies every migration and runs the multi-owner SQL tests.
- `.github/workflows/android-debug-apk.yml`: Android unit tests and debug APK build.

## Remaining hardening

1. Add task lease/recovery semantics so a task claimed by an app that closes unexpectedly can be safely retried without duplicate execution.
2. Add owner notifications for queued tasks and optional background polling with explicit battery/network controls.
3. Add a generic task executor interface so non-Android self-hosted gateways can claim tasks through the same contract.
4. Add rate limits and project-level task quotas at the API/database boundary.
5. Add integration tests against a real Supabase project before production rollout.
6. Configure the Vercel project with the intended Supabase project URL and publishable key; do not add a service-role key to the Android app or gateway request payloads.
