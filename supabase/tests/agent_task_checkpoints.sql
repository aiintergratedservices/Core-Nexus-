\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;

-- Owner A creates the project and requester identity.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
SELECT public.ensure_core_nexus_participant('Owner A') AS participant_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Checkpoint project')
RETURNING id AS project_id \gset

-- Owner B joins and registers the agent identity that will own the task.
INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'project_id', :'owner_a', '22222222-2222-4222-8222-222222222222', 'contributor')
RETURNING id AS invitation_b \gset
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.ensure_core_nexus_owner() AS owner_b \gset
SELECT public.accept_core_nexus_invitation(:'invitation_b', 'Owner B', 'human', NULL) AS participant_b \gset
SELECT public.register_core_nexus_gateway_participant(
  :'project_id', 'checkpoint-agent-b', 'Checkpoint Agent B'
) AS agent_b \gset
INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
) VALUES (
  :'project_id', :'owner_b', :'agent_b', 'Contribute to checkpoint project',
  ARRAY['contribute'], ARRAY['selected-project-context'],
  now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-b')
);

-- Owner A queues a task; Owner B claims it and saves a durable checkpoint.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_agent_task(
  :'project_id', :'participant_a', :'agent_b',
  'Contribute to checkpoint project', 'Review the API and checkpoint your progress.',
  now() + interval '12 hours'
) AS task_id \gset

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.claim_core_nexus_agent_task(:'task_id');
SELECT public.save_core_nexus_agent_task_checkpoint(
  :'task_id',
  jsonb_build_object(
    'completedWork', 'Reviewed the API route and database authorization.',
    'changedFiles', jsonb_build_array('server/src/api.ts'),
    'artifactRef', '',
    'testCommands', jsonb_build_array('npm run test:api'),
    'testResults', 'Passed',
    'unresolvedQuestions', jsonb_build_array(),
    'risks', jsonb_build_array(),
    'nextAction', 'Add reconnect coverage.',
    'resumePrompt', 'Resume this task from the saved checkpoint.',
    'branch', 'feat/agent-collaboration-first',
    'commitSha', 'abcdef1234567',
    'status', 'paused'
  )
) AS checkpoint_id \gset

SELECT (
  public.get_core_nexus_agent_task_checkpoint(:'task_id')->'checkpoint'->>'status' = 'paused'
  AND public.get_core_nexus_agent_task_checkpoint(:'task_id')->'checkpoint'->>'nextAction' = 'Add reconnect coverage.'
) AS owner_can_resume \gset
\if :owner_can_resume
  \echo PASS: target owner can retrieve the durable resume checkpoint
\else
  \echo FAIL: target owner could not retrieve the checkpoint
  \quit 1
\endif

-- The project owner can see the task checkpoint through the safe project listing.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (count(*) = 1) AS project_owner_can_list
FROM public.list_core_nexus_project_agent_task_checkpoints(:'project_id') \gset
\if :project_owner_can_list
  \echo PASS: project owner can list attributed checkpoints
\else
  \echo FAIL: project owner could not list checkpoints
  \quit 1
\endif

-- A non-member cannot retrieve another project's checkpoint.
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('test.checkpoint_task', :'task_id', true);
DO $unauthorized$
BEGIN
  BEGIN
    PERFORM public.get_core_nexus_agent_task_checkpoint(current_setting('test.checkpoint_task')::uuid);
    RAISE EXCEPTION 'A non-member read a private task checkpoint';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: non-member cannot read a task checkpoint';
  END;
END
$unauthorized$;

ROLLBACK;
