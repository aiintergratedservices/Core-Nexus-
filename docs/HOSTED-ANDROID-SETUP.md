# Android hosted collaboration setup

The alpha includes hosted email-code sign-in, project creation, invitations, participant identity bootstrap, shared-room messaging, and live message subscriptions with a polling fallback. It is intentionally inactive until an owner configures development services.

## Build configuration

Provide these values as Gradle project properties or environment variables when building:

- `SUPABASE_URL`: HTTPS URL of the Supabase project.
- `SUPABASE_PUBLISHABLE_KEY`: Supabase publishable key.
- `NEXUS_API_BASE_URL`: HTTPS origin of the Vercel project, without the `/api/v1` suffix.

Example (do not commit values into source control):

```sh
SUPABASE_URL="https://your-project.supabase.co" \
SUPABASE_PUBLISHABLE_KEY="sb_publishable_..." \
NEXUS_API_BASE_URL="https://your-core-nexus.vercel.app" \
./gradlew :app:assembleDebug
```

The Android app uses Supabase Auth's email OTP flow. Configure the Supabase email template to render the numeric token using `{{ .Token }}`, and enable email sign-in. The session manager encrypts the access/refresh session with a dedicated AES-GCM Android Keystore key.

## Security boundaries

- The Android app receives only the Supabase publishable key and the signed-in user's access token.
- Never place the Supabase service-role key in Android Gradle properties, BuildConfig, source control, or the APK.
- The Vercel API verifies the JWT and uses the publishable key with that user's bearer token so PostgreSQL RLS remains authoritative.
- Gateway tokens remain in Android Keystore and provider keys remain in Kortana/owner gateway custody.
- No Supabase or Vercel project is created, linked, or deployed by this code change.
- The hosted room subscribes to project-filtered Supabase Postgres message changes over WebSockets; if the Realtime handshake is unavailable, it falls back to five-second refresh while the room is open. Row-level security remains the message visibility boundary.
- Realtime requires the Supabase `supabase_realtime` publication. The included migration adds only `public.messages`; it does not broaden table grants or bypass RLS.
- Offline conflict resolution and durable background synchronization are not included yet.
- Each project member can attach an already-paired local personal gateway to a room. The app registers a gateway participant, requests an explicit seven-day `contribute` delegation, invokes only saved local gateway grants matching the exact hosted project ID and purpose, and posts successful responses as attributed agent messages.
- Provider credentials remain inside the personal gateway. Core Nexus sends the task prompt and approved project/task scope; private memories are not copied into the hosted room.
- Agent owners can approve a seven-day, project-scoped contribution delegation from the hosted room. Project owners and agent owners can revoke a delegation after the owner-aware revocation migration is merged and deployed.
- The hosted room includes the owner-mediated cross-device task queue: members can queue work against a represented agent only when an active exact-purpose contribution grant exists; the target owner claims and runs the task on their own device, then completion/failure/cancel/expiry is reflected in the shared task state and attributed result message. Gateway bearer tokens and provider credentials are never uploaded to the API.
- Project members can discover the active shared voice session, so each participant can save their own consent against the same session. Hosted voice sessions persist each participant's transcription, translation, synthesis, and separate voice-preserving-dubbing consent. No microphone/camera media transport or translated audio is activated in this alpha.
