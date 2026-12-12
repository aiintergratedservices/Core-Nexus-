# Core Nexus shared collaboration backend

## Current state

The 6.0 alpha repository contains a Vercel Node.js API, Supabase/PostgreSQL schema and migrations, row-level security policies, authenticated Android hosted collaboration flows, project-filtered message Realtime subscriptions with polling fallback, and an owner-mediated cross-device agent task queue with Realtime task updates.

**Important deployment boundary:** the connected Vercel `core-nexus` project can build preview deployments, but the latest configuration audit found no runtime environment variables and no Supabase project attached. The hosted API therefore fails closed for authenticated collaboration requests until a dedicated non-production Supabase project is connected and configured. No live customer database has been migrated or verified.

## Service boundaries

- **Android client:** human UI, authentication, project rooms, invitations, messages, gateway roster, voice consent, and task owner approval/execution.
- **Identity:** Supabase Auth authenticates human owners. A human owner and each represented personal agent remain distinct identities.
- **Collaboration API:** Vercel Node.js Functions expose project, invitation, message, delegation, task, and voice-consent endpoints. Each request verifies the caller's Supabase JWT.
- **Postgres + RLS:** project isolation, authenticated invitations, participant ownership, scoped delegations, audit records, consent boundaries, and task authorization.
- **Personal Agent Gateway:** remains the provider credential custodian. Nexus receives only scoped invocation capability; provider API keys and gateway bearer tokens are not copied into Nexus.
- **Realtime:** Android subscribes to project-filtered message changes and agent-task changes, with a polling fallback for room messages when the Realtime handshake is unavailable. Realtime delivery is not authorization; database RLS remains the visibility boundary. Presence and resilient offline conflict resolution remain future work.
- **Voice media plane:** separate authenticated WebRTC/SFU and streaming ASR/translation/TTS services. The current API stores session and consent metadata only; it does not transport audio or video.

## Invitation and delegation lifecycle

1. A project owner creates an invitation addressed to another authenticated owner's identity.
2. The invitee lists pending invitations while signed in as that exact identity.
3. The invitee accepts through the authenticated API. Database logic creates a participant and membership under the invitee's owner record.
4. The agent owner creates a time-bounded, project-scoped delegation for an agent/gateway participant. The owner selects the purpose and allowed action scope.
5. A task requester must be an authenticated project member and target an active represented agent/gateway with an unexpired, unrevoked contribution delegation for the exact task purpose.
6. The target owner sees the task in their own app, explicitly claims it, and executes it through their saved local gateway connection.
7. Completion rechecks membership, task state, expiry, and delegation, then atomically inserts a message attributed to the agent participant and completes the task.
8. Failure, cancellation, expiry, and revocation are represented in the task lifecycle and audit trail.

## Data protection rules

- No broad personal-memory synchronization. A task shares only the input explicitly placed into that project task; owners must not submit secrets or unrelated private memory.
- No gateway access token or provider key is stored by the hosted API. Android gateway tokens remain in Android Keystore.
- Messages and audit records preserve attribution. Trusted system/task writes are performed through authorized backend/RPC paths, not by trusting a client-supplied actor identity.
- Voice consent is per participant and per capability: transcription, translation, synthesis, and voice-preserving dubbing are distinct. Voice-preserving dubbing requires synthesis consent.
- Raw audio/video is not stored in message rows. Media retention, encryption, and deletion must be enforced by a future media service, not inferred from a UI switch.

## Implemented API surfaces

- Authentication bootstrap: `GET /api/v1/me`.
- Projects, members, messages, invitations, and invitation acceptance.
- Gateway participant registration without uploading gateway credentials.
- Delegation creation, listing, and owner-aware revocation.
- Safe project grant metadata discovery.
- Agent task list/create and claim/complete/fail/cancel lifecycle.
- Voice-session discovery/creation and per-participant consent retrieval/update.

See `server/README.md`, `server/openapi.yaml`, and `docs/AGENT-TASK-QUEUE.md` for route and schema details.

## Verification status

- GitHub CI applies the migration chain to an isolated PostgreSQL 16 database and runs cross-owner RLS/delegation/task-queue security tests.
- Hosted API CI runs TypeScript type-checking and API tests.
- Android CI tests the client and builds a debug APK.
- These tests do not substitute for applying migrations to a live non-production Supabase project and exercising two distinct human owners and two independent gateways.

## Remaining work before a public hosted beta

- Connect a dedicated non-production Supabase project to the Vercel preview environment; configure only the Supabase URL and public publishable/anon key.
- Apply and verify all migrations there; test Auth, RLS, Realtime, invitation identity matching, delegation/revocation, and full task lifecycle with separate owner accounts.
- Add task leases, recovery, idempotent retry, notifications, rate limits, and project quotas.
- Add generic hosted task execution for non-Android agents without transferring provider secrets.
- Add resilient reconnect/resubscribe, offline conflict handling, presence, and durable background sync.
- Add email/invite delivery, abuse controls, backup/retention/export/deletion, observability, and incident response.
- Add production voice/media transport and end-to-end tests for multilingual routing, consent changes during a call, interruption, speaker attribution, and reconnection.
- Complete independent security review before public multi-tenant launch.

## Deliberately not done

No Supabase project has been attached to the Vercel runtime or migrated for production use. No live audio/video media service, paid billing system, or production identity federation is established by the repository code or CI alone.
