# Core Nexus shared collaboration backend

## Current state

The Android alpha supports owner-approved connections to multiple independent personal agents, parallel task dispatch, and a visual Collective hub. The gold beams and moving information spheres are driven by actual authorized invocation states and attributed results; the animation does not fabricate agent activity.

The repository now contains a Supabase/PostgreSQL base schema, row-level security migrations, cross-owner invitations, and a Vercel Node.js HTTP API. PostgreSQL CI verifies tenant isolation and delegation rules. **No live Supabase or Vercel project has been connected, migrated, or deployed.** The hosted API source is not a production service until it is configured and deployed into an owner-selected project.

## Service boundaries

- **Android client:** human UI, AI identity design, local Collective visualization, gateway roster, voice preferences, and local state.
- **Identity:** Supabase Auth authenticates human owners. An owner and each represented personal agent remain distinct identities.
- **Collaboration API:** Vercel Node.js Functions expose project, invitation, message, delegation, and voice-consent endpoints. Each request verifies the caller's Supabase JWT.
- **Postgres + RLS:** project isolation, authenticated invitations, participant ownership, scoped delegations, append-only messages/audit records, gateway metadata, and consent boundaries.
- **Personal Agent Gateway:** remains the provider credential custodian. Nexus receives only scoped invocation capability; provider API keys and gateway bearer tokens are not copied into Nexus.
- **Realtime:** hosted multi-device room subscriptions and presence are not yet implemented. Any future realtime channel must be filtered by project membership; realtime itself is not authorization.
- **Voice media plane:** separate authenticated WebRTC/SFU and streaming ASR/translation/TTS services. The current API stores session and consent metadata only; it does not transport audio or video.

## Invitation and delegation lifecycle

1. A project owner creates an invitation addressed to another authenticated owner's identity.
2. The invitee lists pending invitations while signed in as that exact identity.
3. The invitee accepts through the authenticated API. The database function creates a participant and membership under the invitee's owner record.
4. The agent owner creates a time-bounded, project-scoped delegation for an agent/gateway participant. The owner selects purpose, actions, data references, provider allowlist, and consent receipt.
5. Each agent contribution must match active project membership and a non-revoked delegation with the `contribute` action.
6. Revocation blocks subsequent client contributions. Messages are attributed to the participant and project; the human owner retains final decision authority.
7. Invitation IDs are not treated as bearer credentials. Acceptance requires an authenticated subject match.

## Data protection rules

- No broad personal-memory synchronization. Delegations name only owner-selected data references; a future context resolver must enforce those references at read time.
- No gateway access token or provider key is stored by the hosted API. Android gateway tokens remain in Android Keystore.
- Messages and audit records are append-only for ordinary authenticated clients. Coordinator/system messages and audit/invocation metadata are reserved for trusted backend writers.
- Voice consent is per participant and per capability: transcription, translation, synthesis, and voice-preserving dubbing are distinct. Voice-preserving dubbing requires synthesis consent.
- Raw audio/video is not stored in message rows. Media retention, encryption, and deletion must be enforced by the media service, not inferred from a UI switch.

## Remaining work before public hosted rooms

- Connect a non-production Supabase project and apply the migration chain after owner review and backup planning.
- Connect a non-production Vercel project, configure only the Supabase URL and publishable/anon key, and deploy the API.
- Integrate Android sign-in, project list, invitations, messages, and delegation flows with the hosted API.
- Add Supabase Realtime subscriptions with reconnect/resubscribe and permission re-checks.
- Add trusted server-side gateway invocation and lifecycle audit functions; do not route provider secrets through the Android client.
- Add email/invite delivery, rate limits, abuse controls, backup/retention, and incident response.
- Add production voice/media transport and end-to-end tests for multilingual routing, consent changes during a call, interruption, speaker attribution, and reconnection.
- Complete independent security review before public multi-tenant launch.

## Deliberately not done

No Supabase project, Vercel project, database, deployment, authentication provider, media service, or billing resource has been created or changed. The local alpha and CI are build/test artifacts, not a public hosted collaboration service.
