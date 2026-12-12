\set ON_ERROR_STOP on
BEGIN;

-- The owner creates an invitation using the normal authenticated project flow.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_id \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_id', 'Agent identity broker test')
RETURNING id AS project_id \gset
SELECT public.create_core_nexus_room_invitation(
  :'project_id', repeat('a', 64), 'contributor', now() + interval '1 day'
) AS invitation_id \gset

-- The agent redeems as anon: no Supabase Auth user/session exists.
SET LOCAL ROLE anon;
SELECT public.redeem_core_nexus_agent_invitation(
  repeat('a', 64), 'Kortana', 'gateway', 'kortana-primary'
) AS request_id \gset

-- The room owner sees and approves the pending request, then issues a one-time credential hash.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_id', TRUE) AS participant_id \gset
SELECT public.issue_core_nexus_agent_credential(
  :'project_id', :'request_id', repeat('b', 64), now() + interval '30 days'
) AS credential_id \gset

-- The agent uses its Core Nexus credential directly through anon RPCs.
SET LOCAL ROLE anon;
SELECT (
  SELECT count(*) = 1
  FROM public.authenticate_core_nexus_agent(repeat('b', 64))
  WHERE project_id = :'project_id'::uuid
    AND participant_id = :'participant_id'::uuid
    AND 'room.read' = ANY(scopes)
    AND 'room.message.write' = ANY(scopes)
) AS agent_authenticates \gset
\if :agent_authenticates
  \echo PASS: agent authenticates with a Core Nexus credential and no Supabase Auth session
\else
  \echo FAIL: Core Nexus agent credential was not accepted
  \quit 1
\endif

SELECT public.post_core_nexus_agent_message(repeat('b', 64), 'Kortana is connected to the project room.') AS message_id \gset
SELECT (
  SELECT count(*) = 1
  FROM public.list_core_nexus_agent_messages(repeat('b', 64))
  WHERE id = :'message_id'::uuid AND participant_id = :'participant_id'::uuid
) AS attributed_message \gset
\if :attributed_message
  \echo PASS: agent can post and read attributed room messages
\else
  \echo FAIL: agent message was not attributed or visible
  \quit 1
\endif

-- Revocation is immediate for subsequent requests.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.revoke_core_nexus_agent_credential(:'project_id', :'credential_id');
SET LOCAL ROLE anon;
SELECT (
  SELECT count(*) = 0 FROM public.authenticate_core_nexus_agent(repeat('b', 64))
) AS revoked_credential_denied \gset
\if :revoked_credential_denied
  \echo PASS: revoked agent credential can no longer authenticate
\else
  \echo FAIL: revoked agent credential remained valid
  \quit 1
\endif

ROLLBACK;
