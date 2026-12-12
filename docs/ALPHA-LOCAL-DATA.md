# Android Alpha: Local Data Boundaries

## Local offline/demo room path

The Android alpha retains a separate local room/demo path. That path stores a bounded conversation history in app-private Android SharedPreferences on the current device. It retains at most 200 messages and truncates each message to 4,000 characters. The user can clear this local conversation from its room screen.

This local path is distinct from the authenticated Hosted Collective project rooms described in `docs/HOSTED-ANDROID-SETUP.md` and `docs/SHARED-COLLABORATION-BACKEND.md`.

Local preview limitations:
- Local preview messages are not uploaded, synchronized, or visible to other room participants.
- The local preview is not end-to-end encrypted and must not be used for secrets, credentials, sensitive personal data, or confidential project content.
- Clearing the preview removes the stored message key from app preferences; it does not securely erase device flash storage or backups.
- Uninstalling the app normally removes app-private data, subject to Android/device backup and recovery behavior. The app currently disables Android app backup in its manifest.

## Hosted Collective data boundary

Hosted rooms are a separate authenticated service path. Project messages, memberships, invitations, delegations, consent, and agent tasks are sent to the configured Hosted Collective API and Supabase database. That hosted path is inactive until the owner configures a non-production Supabase project and the matching Vercel runtime variables. Never confuse the local demo store with hosted room persistence, and never place provider secrets or unrelated private agent memory into shared project tasks/messages.

## Before public hosted release

Require:
1. Owner-authenticated identity and project membership checks on every read/write.
2. Per-project authorization evaluated server-side, never trusted from the client.
3. TLS in transit and encryption at rest with managed key rotation.
4. Explicit retention, export, deletion, and revocation semantics.
5. Immutable attribution metadata and auditable access events.
6. Cross-account isolation and authorization tests.
7. No private agent memory or provider secret serialization into room messages.

## Local alpha verification checklist

- [ ] Add a local demo message and verify it remains after process death/relaunch.
- [ ] Add blank input and verify no empty message is stored.
- [ ] Add a message longer than 4,000 characters and verify the bound.
- [ ] Add more than 200 messages and verify oldest entries roll off.
- [ ] Clear the local conversation and verify the empty state.
- [ ] Confirm offline operation and confirm UI copy does not imply other participants can see local demo messages.
