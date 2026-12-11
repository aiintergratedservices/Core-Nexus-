# Supabase collaboration security migration

This migration adds PostgreSQL row-level security and owner-approved cross-owner project invitations for the hosted Collective foundation.

## What it enforces

- Every authenticated account maps to one Core Nexus owner record.
- Project reads are limited to the owner and active project members.
- A project owner can invite another authenticated owner; the invitee must accept while authenticated before a participant/membership is created.
- Agent and gateway participants are represented under the inviting owner's account, not as anonymous room-wide identities.
- Agent contributions require an active, owner-controlled delegation containing the `contribute` action.
- Messages and audit records are append-only for authenticated clients.
- Gateway credentials/records remain visible only to their owner; invocation metadata is scoped to its gateway/delegation owner.
- Voice session membership and per-participant consent are checked separately.

## Apply

Use Supabase CLI migrations against a development project first. The migration chain includes the base collaboration schema followed by the RLS/invitation layer. This repository does not contain project credentials, and this PR does not apply anything to a live Supabase project.

1. Review the ordered migrations and test workflow.
2. Link a non-production Supabase project.
3. Apply migrations with `supabase db push`.
4. Verify policies with two test accounts and an isolated third account.
5. Only then plan production rollout and backups.

The CI test creates a minimal local `auth.uid()` shim and runs the migration against PostgreSQL 16. Supabase supplies its own `auth.uid()` implementation.

The migration intentionally does not enable realtime publication, storage buckets, service-role access from Android, or provider-key storage in the database. Those require separate threat-modelled changes.
