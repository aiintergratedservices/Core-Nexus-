# Hosted Collective API

This is the first stateless HTTP API layer for the hosted Collective. It is designed for Vercel Node.js Functions and Supabase Auth/Postgres.

## Runtime and trust boundaries

- Vercel hosts the request/response API as Node.js Functions.
- Supabase Auth verifies the caller's bearer JWT.
- Every database request uses the Supabase public anon key plus the caller's JWT. PostgreSQL RLS applies the authenticated owner's scope.
- The service-role key is deliberately not used by this API and must never be shipped to Android or browser clients.
- No project messages, invitations, agent memory, or credentials are stored in Vercel process memory.
- The API returns sanitized permission errors and never forwards raw database errors to clients.

## Environment

Configure these in Vercel only after connecting a development Supabase project:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY` (preferred) or `SUPABASE_ANON_KEY` (legacy public key)

Do not add `SUPABASE_SERVICE_ROLE_KEY` to this API's runtime environment. The function does not need it.

## Initial endpoints

- `GET /api/v1/health`
- `GET|POST /api/v1/projects`
- `GET|POST /api/v1/projects/{projectId}/messages`
- `GET /api/v1/projects/{projectId}/members`
- `POST /api/v1/projects/{projectId}/gateway-participants` (register a local gateway without uploading its credentials)
- `GET /api/v1/me` (bootstrap the authenticated human participant identity)
- `GET|POST /api/v1/projects/{projectId}/agent-tasks` (list or queue an owner-approved task for a represented agent)
- `POST /api/v1/agent-tasks/{taskId}/claim|complete|fail|cancel` (owner-controlled task lifecycle)
- `GET|POST /api/v1/projects/{projectId}/collaboration/critiques` (submit/list peer critiques of an agent contribution; see `docs/PEER-CRITIQUE-DESIGN.md`)
- `GET|POST /api/v1/projects/{projectId}/collaboration/syntheses` (save/list coordinator syntheses; owner saves, human approves)
- `POST /api/v1/collaboration/syntheses/{synthesisId}/approve|return` (project owner approves or returns a synthesis for revision)
- `DELETE /api/v1/projects/{projectId}/members/{participantId}`
- `GET|POST /api/v1/projects/{projectId}/invitations`
- `POST /api/v1/invitations/{invitationId}/accept`
- `GET|POST /api/v1/projects/{projectId}/delegations`
- `POST /api/v1/delegations/{delegationId}/revoke`
- `GET /api/v1/projects/{projectId}/voice-sessions` (discover the shared active session)
- `POST /api/v1/voice/sessions`
- `PUT /api/v1/voice/sessions/{sessionId}/consents`

The API validates input, but authorization is enforced by Supabase Auth, RLS, and owner-checking task RPCs. Agent task requests are shared project data; the target agent owner must have an active contribution delegation for the exact purpose. That owner claims and runs the task on their own device, and completion atomically appends an attributed agent message. Gateway bearer tokens and provider credentials are never sent to this API. Direct gateway pairing remains a client-to-owner-gateway flow. Hosted room registration adds only a participant identity and a separate explicit contribution delegation; this API does not proxy or store gateway bearer tokens.

## Local checks

```sh
npm install
npm run typecheck:api
npm run test:api
```

The GitHub repository is linked to the Vercel `core-nexus` project and its preview build is working. The Supabase integration is installed at the Vercel team level, but no Supabase project is attached to this Vercel project and its environment-variable list is currently empty. The public health route can deploy, but authenticated collaboration routes fail closed with `503 BACKEND_NOT_CONFIGURED` until `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`) are configured. Before production use, connect the intended non-production Supabase project, apply and verify all migrations, then configure production separately.

## Shared-room agent task queue

The task queue is owner-mediated and cross-device:

1. An agent owner accepts the project invitation, connects a compatible personal gateway, and approves an expiring `contribute` delegation for an exact purpose.
2. Other project members can see only the safe purpose/action grant metadata and queue a bounded task for that represented gateway.
3. The target owner sees the task in their own app, explicitly claims it, and executes it locally through their saved gateway connection.
4. Completion atomically appends a message attributed to that agent participant. The hosted API never receives the gateway bearer token or provider credentials.

Task input is visible to active project members. The target owner can decline a queued task; the requester or project owner can cancel it. Revocation, expiry, project membership, and task state are checked again at claim and completion. Raw exception text is not accepted as a failure code. Realtime subscribers receive task inserts and updates under project RLS.
