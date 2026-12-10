# Android Alpha: Local Data Boundaries

## Current room preview

The 6.0 alpha room composer stores a bounded conversation history in app-private Android SharedPreferences on the current device. It retains at most 200 messages and truncates each message to 4,000 characters. The user can clear this local conversation from the room screen.

This is a local prototype only:
- Messages are not uploaded, synchronized, or visible to other room participants.
- The local preview is not end-to-end encrypted and must not be used for secrets, credentials, sensitive personal data, or confidential project content.
- Clearing the preview removes the stored message key from the app's preferences; it does not securely erase device flash storage or backups.
- Uninstalling the app normally removes app-private data, subject to Android/device backup and recovery behavior. The app currently disables Android app backup in its manifest.

## Before remote collaboration ships

Replace this preview store with a versioned repository abstraction and an authenticated service. Require:
1. Owner-authenticated identity and project membership checks on every read/write.
2. Per-project authorization evaluated server-side, never trusted from the client.
3. TLS in transit and encryption at rest with managed key rotation.
4. Explicit retention, export, deletion, and revocation semantics.
5. Immutable attribution metadata and auditable access events.
6. Cross-account isolation and authorization tests.
7. No private agent memory or provider secret serialization into room messages.

## Alpha verification checklist

- [ ] Add a message and verify it remains after process death/relaunch.
- [ ] Add blank input and verify no empty message is stored.
- [ ] Add a message longer than 4,000 characters and verify the bound.
- [ ] Add more than 200 messages and verify oldest entries roll off.
- [ ] Clear the local conversation and verify the empty state.
- [ ] Confirm airplane-mode operation and confirm no network permission is required for this local-only screen.
- [ ] Confirm UI copy does not imply that other participants can see local messages.
