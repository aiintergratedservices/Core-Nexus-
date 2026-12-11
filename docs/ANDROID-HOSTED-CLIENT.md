# Android hosted Collective client

The Android app now has a transport client for the hosted collaboration API defined in `server/src/api.ts`.

## Current behavior

- Uses the user's short-lived Supabase access JWT through an injected token provider.
- Sends only the user's JWT to the API. The Supabase publishable/anon key stays server-side; a service-role key is never accepted by this client.
- Requires HTTPS for remote hosts. Plain HTTP is allowed only for localhost development.
- Rejects API URLs containing credentials, query strings, fragments, or unexpected paths.
- Applies connection/read timeouts, a 100 KB request limit, and a 1 MB response limit.
- Does not retry writes, persist tokens, or log request bodies or authorization headers.
- Exposes project, message, membership, invitation, scoped delegation, revocation, voice-session, and consent operations.
- Preserves server error codes in a typed exception without exposing database internals.

## Not yet wired to the app shell

The current alpha has no Supabase sign-in screen/session provider, and no hosted Supabase/Vercel deployment has been provisioned. The app therefore continues using `LocalRoomStore` and the existing owner-approved personal-agent gateway path. This client is deliberately dependency-injected so a later auth implementation can supply an access token without putting secrets into the room store or gateway roster.

## Next integration steps

1. Configure a development Supabase project and Vercel API deployment only after the owner connects those accounts and approves the resources.
2. Add Supabase Auth sign-in, refresh-token handling, and Android Keystore-backed session storage.
3. Inject the signed-in user's access token into `HostedCollectiveApi`.
4. Add a hosted-room repository that syncs messages and membership while retaining local-first drafts and clear offline status.
5. Exercise invitation, revocation, and RLS boundaries against the development project before production use.

The API client does not imply that a hosted room or live voice transport is currently available.
