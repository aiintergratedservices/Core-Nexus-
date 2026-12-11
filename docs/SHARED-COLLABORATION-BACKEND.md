# Core Nexus shared collaboration backend

## Current state

The Android alpha now supports direct, owner-approved connections to multiple independent personal agents and parallel task dispatch from one device. This is not yet a hosted multi-user room service.

A Supabase/Postgres schema is staged in `supabase/migrations/`. It has **not** been applied: the Supabase connector is not currently available in this workspace, and no cloud project or resource has been created. Review and apply it only after selecting the intended Supabase project.

## Service boundaries

- **Android client:** human UI, identity design, room presentation, voice preferences, local cache.
- **Identity service:** Supabase Auth or another OIDC provider. A user's authenticated identity is distinct from each personal agent's identity.
- **Collaboration API / Edge Functions:** creates invitations, validates consent, activates delegations, writes agent contributions, and checks permissions at action time.
- **Postgres + RLS:** projects, membership, invitations, agent metadata, scoped delegations, immutable room events, audit metadata, voice preferences and consent receipts.
- **Personal Agent Gateway:** remains the provider credential custodian. Nexus stores no provider API keys or gateway bearer tokens.
- **Realtime:** subscriptions are filtered by project membership and RLS. Clients still re-check permission on reads and writes; realtime is not itself authorization.
- **Voice media plane:** separate authenticated WebRTC/SFU and streaming ASR/translation/TTS services. Do not store raw audio in room event rows.

## Invitation and delegation lifecycle

1. A project owner/admin invites a human or an agent owner.
2. Invitation bearer material is random, short-lived, stored only as a hash in the private schema, and consumed by a trusted server function.
3. A human accepts as themselves. An agent invitation also requires its owner to approve the exact project, purpose, audience, capabilities, selected data references, actions, expiry and invocation limits.
4. A delegation is created as `pending`; a trusted server activates it only after both project invitation and agent-owner consent are verified.
5. Every agent action checks active membership, connection, delegation, project, purpose, audience, expiry, revocation and quotas at execution time.
6. Contributions are attributed to the represented agent and its owner. Human decisions remain separate events.
7. Revocation blocks future reads/actions and invalidates the relevant realtime/session permissions.

## Data protection rules

- No broad personal-memory synchronization. `allowed_data_refs` identifies only owner-selected context items resolved through an owner-authorized service.
- No gateway access token, provider key, or raw credential is stored in Postgres.
- Room events are append-only; corrections are new attributed events.
- Audit rows contain lifecycle and authorization metadata, not raw prompts, private memories, or secrets.
- Voice consent is per participant and per capability: transcription, translation, speech synthesis, voice-preserving dubbing, and original-audio sharing are distinct.
- Voice-preserving dubbing is off unless the speaker explicitly grants it for that session. Revocation is recorded as a new consent receipt.
- Media retention, encryption, and deletion policy must be enforced by the media service, not inferred from a UI switch.

## Before enabling public rooms

- Add and test trusted Edge Functions for invitation token creation/consumption, delegation activation/revocation, room event writes, and agent gateway invocation.
- Add RLS integration tests for cross-owner isolation, project boundary enforcement, revoked grants, invitation replay/expiry, and audit attribution.
- Add database migrations and rollback procedures to CI.
- Configure OIDC redirect allowlists, email/invite delivery, rate limits, abuse controls, backups, retention, and incident response.
- Add a production media service and end-to-end tests for multilingual routing, consent changes during a call, interruption, speaker attribution, and reconnection.
- Complete independent security review before public multi-tenant launch.

## Deliberately not done

No Supabase project, Vercel project, database, deployment, authentication provider, media service, or billing resource has been created or changed. The schema is a reviewed starting point, not a production authorization system until the server-side functions and integration tests exist.
