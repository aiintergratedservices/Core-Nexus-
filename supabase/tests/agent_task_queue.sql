\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;

-- Owner A creates a shared project and their human identity.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
SELECT public.ensure_core_nexus_participant('Owner A') AS participant_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Agent task project')
RETURNING id AS shared_project \gset

-- Invite Owner B, who owns the target gateway and its consent.
INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'shared_project', :'owner_a', '22222222-2222-4222-8222-222222222222', 'contributor')
RETURNING id AS invite_b \gset

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.ensure_core_nexus_owner() AS owner_b \gset
SELECT public.ensure_core_nexus_participant('Owner B') AS participant_b \gset
SELECT public.accept_core_nexus_invitation(:'invite_b', 'Owner B', 'human', NULL) AS accepted_b \gset
SELECT public.register_core_nexus_gateway_participant(
  :'shared_project', 'owner-b-personal-agent', 'Owner B Personal Agent'
) AS gateway_b \gset

INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
) VALUES (
  :'shared_project', :'owner_b', :'gateway_b',
  'Contribute to this shared project', ARRAY['contribute'],
  ARRAY['selected-project-context'], now() + interval '1 day',
  jsonb_build_object('approvedBy', 'owner-b')
) RETURNING id AS delegation_b \gset

-- Invite a third, non-owner member to verify that only safe grant metadata is shared.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'shared_project', :'owner_a', '33333333-3333-4333-8333-333333333333', 'contributor')
RETURNING id AS invite_c \gset
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT public.ensure_core_nexus_owner() AS owner_c \gset
SELECT public.ensure_core_nexus_participant('Owner C') AS participant_c \gset
SELECT public.accept_core_nexus_invitation(:'invite_c', 'Owner C', 'human', NULL) AS accepted_c \gset

-- Owner C can discover the target's safe purpose/action grant, not private consent details.

SELECT (
  SELECT purpose = 'Contribute to this shared project'
    AND allowed_actions = ARRAY['contribute']::text[]
  FROM public.list_core_nexus_project_agent_grants(:'shared_project')
  WHERE subject_participant_id = :'gateway_b'::uuid
) AS safe_grant_visible \gset
\if :safe_grant_visible
  \echo PASS: project members can discover only the agent's approved purpose and actions
\else
  \echo FAIL: safe agent grant discovery did not return the approved scope
  \quit 1
\endif
SELECT (count(*) = 0) AS private_grant_hidden
FROM public.delegations WHERE subject_participant_id = :'gateway_b'::uuid \gset
\if :private_grant_hidden
  \echo PASS: project member cannot directly read another owner's private delegation row
\else
  \echo FAIL: private delegation row was exposed
  \quit 1
\endif

-- Owner A queues a bounded task for Owner B's specifically delegated agent.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_agent_task(
  :'shared_project', :'participant_a', :'gateway_b',
  'Contribute to this shared project', 'Review the proposal and return a concise critique.',
  now() + interval '12 hours'
) AS task_id \gset

-- The requester cannot claim or complete another owner's agent task.
SELECT set_config('test.agent_task_id', :'task_id', true);
DO $owner_scope$
BEGIN
  BEGIN
    PERFORM public.claim_core_nexus_agent_task(current_setting('test.agent_task_id')::uuid);
    RAISE EXCEPTION 'Requester unexpectedly claimed another owner agent task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: requester cannot claim another owner agent task';
  END;
END
$owner_scope$;

-- Only Owner B can claim and complete the task; the result is attributed to the gateway.
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.claim_core_nexus_agent_task(:'task_id');
SELECT public.complete_core_nexus_agent_task(
  :'task_id', 'Owner B agent contribution: concise critique.'
) AS result_message \gset

SELECT (
  SELECT status = 'completed' AND result_message_id = :'result_message'::uuid
  FROM public.agent_tasks WHERE id = :'task_id'::uuid
) AS task_completed \gset
\if :task_completed
  \echo PASS: owner-controlled agent completed the queued task
\else
  \echo FAIL: task completion state or result reference is incorrect
  \quit 1
\endif

SELECT (
  SELECT kind = 'agent'
    AND participant_id = :'gateway_b'::uuid
    AND content = 'Owner B agent contribution: concise critique.'
  FROM public.messages WHERE id = :'result_message'::uuid
) AS result_attributed \gset
\if :result_attributed
  \echo PASS: task output is atomically posted under the represented agent identity
\else
  \echo FAIL: task output attribution is incorrect
  \quit 1
\endif


-- The target owner can decline a queued task without executing it.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_agent_task(
  :'shared_project', :'participant_a', :'gateway_b',
  'Contribute to this shared project', 'A second task that the target owner may decline.',
  now() + interval '12 hours'
) AS decline_task_id \gset
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.cancel_core_nexus_agent_task(:'decline_task_id');
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (SELECT status = 'cancelled' FROM public.agent_tasks WHERE id = :'decline_task_id'::uuid)
  AS target_owner_declined \gset
\if :target_owner_declined
  \echo PASS: target agent owner can decline a queued task
\else
  \echo FAIL: target owner cancellation did not update task state
  \quit 1
\endif

-- Revocation prevents new tasks even if the agent remains a room member.
UPDATE public.delegations SET revoked_at = now() WHERE id = :'delegation_b'::uuid;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
DO $revocation$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      (SELECT id FROM public.projects WHERE name = 'Agent task project'),
      (SELECT id FROM public.participants WHERE external_subject = '11111111-1111-4111-8111-111111111111' AND subject_type = 'human'),
      (SELECT id FROM public.participants WHERE external_subject = 'owner-b-personal-agent' AND subject_type = 'gateway'),
      'Contribute to this shared project', 'This must be denied after revocation.',
      now() + interval '1 hour'
    );
    RAISE EXCEPTION 'Task unexpectedly queued after delegation revocation';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: revoked agent delegation blocks new task requests';
  END;
END
$revocation$;

ROLLBACK;
