\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;

-- Owner A creates a project and two contributor agents. Both agents belong
-- to Owner A (the invitation creator), mirroring the broker test pattern.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
SELECT public.ensure_core_nexus_participant('Owner A') AS participant_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Agent task visibility test')
RETURNING id AS project_id \gset

SELECT public.create_core_nexus_room_invitation(
  :'project_id', repeat('a', 64), 'contributor', now() + interval '1 day'
) AS invitation_a \gset
SELECT public.create_core_nexus_room_invitation(
  :'project_id', repeat('d', 64), 'contributor', now() + interval '1 day'
) AS invitation_b \gset

SET LOCAL ROLE anon;
SELECT public.redeem_core_nexus_agent_invitation(
  repeat('a', 64), 'Relay A', 'agent', 'relay-a-01'
) AS request_a \gset
SELECT public.redeem_core_nexus_agent_invitation(
  repeat('d', 64), 'Relay B', 'agent', 'relay-b-01'
) AS request_b \gset

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_a', TRUE) AS participant_relay_a \gset
SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_b', TRUE) AS participant_relay_b \gset
SELECT public.issue_core_nexus_agent_credential(
  :'project_id', :'request_a', repeat('b', 64), now() + interval '30 days'
) AS credential_a \gset
SELECT public.issue_core_nexus_agent_credential(
  :'project_id', :'request_b', repeat('c', 64), now() + interval '30 days'
) AS credential_b \gset

-- Owner A approves the exact purpose for both agents.
INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
) VALUES
  (:'project_id', :'owner_a', :'participant_relay_a',
   'Draft a summary', ARRAY['contribute'], ARRAY['selected-project-context'],
   now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-a')),
  (:'project_id', :'owner_a', :'participant_relay_b',
   'Draft a summary', ARRAY['contribute'], ARRAY['selected-project-context'],
   now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-a'));

-- Owner A queues one task per agent.
SELECT public.create_core_nexus_agent_task(
  :'project_id', :'participant_a', :'participant_relay_a',
  'Draft a summary', 'Summarize for A.', now() + interval '24 hours'
) AS task_a \gset
SELECT public.create_core_nexus_agent_task(
  :'project_id', :'participant_a', :'participant_relay_b',
  'Draft a summary', 'Summarize for B.', now() + interval '24 hours'
) AS task_b \gset

-- Agent A sees only its own queued task; agent B's task input never leaks.
SET LOCAL ROLE anon;
SELECT (
  SELECT count(*) = 1 AND min(id) = :'task_a'::uuid
  FROM public.list_core_nexus_agent_tasks(repeat('b', 64))
) AS agent_a_sees_only_own_task \gset
\if :agent_a_sees_only_own_task
  \echo PASS: agent A sees only its own queued task
\else
  \echo FAIL: agent A saw another agent's task or missed its own
  \quit 1
\endif

SELECT (
  SELECT count(*) = 1 AND min(id) = :'task_b'::uuid
  FROM public.list_core_nexus_agent_tasks(repeat('c', 64))
) AS agent_b_sees_only_own_task \gset
\if :agent_b_sees_only_own_task
  \echo PASS: agent B sees only its own queued task
\else
  \echo FAIL: agent B saw another agent's task or missed its own
  \quit 1
\endif

SELECT (
  SELECT count(*) = 0
  FROM public.list_core_nexus_agent_tasks(repeat('b', 64))
  WHERE input LIKE '%for B.%'
) AS no_cross_agent_input_leak \gset
\if :no_cross_agent_input_leak
  \echo PASS: no other agent's task input leaks through the visibility RPC
\else
  \echo FAIL: cross-agent task input leaked
  \quit 1
\endif

-- Completed tasks are not returned (open only): owner claims + completes A's task.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.claim_core_nexus_agent_task(:'task_a');
SELECT public.complete_core_nexus_agent_task(:'task_a', 'Summary for A.');
SET LOCAL ROLE anon;
SELECT (
  SELECT count(*) = 0
  FROM public.list_core_nexus_agent_tasks(repeat('b', 64))
) AS completed_task_hidden \gset
\if :completed_task_hidden
  \echo PASS: completed tasks are not returned by the visibility RPC
\else
  \echo FAIL: completed task still visible to the agent
  \quit 1
\endif
SELECT (
  SELECT count(*) = 1
  FROM public.list_core_nexus_agent_tasks(repeat('c', 64))
) AS other_agent_task_still_visible \gset
\if :other_agent_task_still_visible
  \echo PASS: completing one agent's task does not hide another agent's task
\else
  \echo FAIL: unrelated agent task disappeared
  \quit 1
\endif

-- Cursor: agent B posts two messages; listing after the first returns only the second.
SELECT public.post_core_nexus_agent_message(repeat('c', 64), 'First message from B.') AS msg_1 \gset
SELECT public.post_core_nexus_agent_message(repeat('c', 64), 'Second message from B.') AS msg_2 \gset
SELECT (
  SELECT count(*) = 2
  FROM public.list_core_nexus_agent_messages(repeat('c', 64))
) AS unfiltered_messages \gset
\if :unfiltered_messages
  \echo PASS: unfiltered message list returns both messages
\else
  \echo FAIL: unfiltered message list is wrong
  \quit 1
\endif
SELECT created_at AS msg_1_at FROM public.messages WHERE id = :'msg_1'::uuid \gset
SELECT (
  SELECT count(*) = 1 AND min(id) = :'msg_2'::uuid
  FROM public.list_core_nexus_agent_messages(repeat('c', 64), :'msg_1_at'::timestamptz, :'msg_1'::uuid)
) AS cursor_returns_only_later \gset
\if :cursor_returns_only_later
  \echo PASS: (created_at, id) cursor returns only later messages
\else
  \echo FAIL: message cursor did not filter correctly
  \quit 1
\endif

-- Revoked credential cannot list tasks (42501). Exceptions are caught in a
-- DO block so the script can assert instead of aborting.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.revoke_core_nexus_agent_credential(:'project_id', :'credential_b');
CREATE TEMP TABLE relay_asserts (name TEXT PRIMARY KEY, passed BOOLEAN);
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.list_core_nexus_agent_tasks(repeat('c', 64));
    INSERT INTO relay_asserts VALUES ('revoked-denied', FALSE);
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO relay_asserts VALUES ('revoked-denied', TRUE);
  END;
END $$;
SELECT (SELECT passed FROM relay_asserts WHERE name = 'revoked-denied') AS revoked_denied \gset
\if :revoked_denied
  \echo PASS: revoked credential cannot list tasks
\else
  \echo FAIL: revoked credential still listed tasks
  \quit 1
\endif

-- Expired credential cannot list tasks. The expiry is set directly (the
-- test session runs as superuser, so RLS is bypassed for this update).
SET LOCAL ROLE postgres;
UPDATE public.core_nexus_agent_credentials
SET expires_at = now() - interval '1 hour'
WHERE id = :'credential_a'::uuid;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.list_core_nexus_agent_tasks(repeat('b', 64));
    INSERT INTO relay_asserts VALUES ('expired-denied', FALSE);
  EXCEPTION WHEN insufficient_privilege THEN
    INSERT INTO relay_asserts VALUES ('expired-denied', TRUE);
  END;
END $$;
SELECT (SELECT passed FROM relay_asserts WHERE name = 'expired-denied') AS expired_denied \gset
\if :expired_denied
  \echo PASS: expired credential cannot list tasks
\else
  \echo FAIL: expired credential still listed tasks
  \quit 1
\endif

ROLLBACK;
