# Android hosted collaboration setup

The alpha includes the hosted sign-in and project/invitation client, but it is intentionally inactive until an owner configures development services.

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
- Hosted realtime sync and media transport are not included; the screen refreshes project and invitation lists over HTTPS.
