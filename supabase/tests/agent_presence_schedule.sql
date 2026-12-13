\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;

-- Owner A creates a project and one contributor agent (broker test pattern).
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
SELECT public.ensure_core_nexus_participant('Owner A') AS participant_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Agent presence and schedule test')
RETURNING id AS project_id \gset
SELECT public.create_core_nexus_room_invitation(
  :'project_id', repeat('a', 64), 'contributor', now() + interval '1 day'
) AS invitation_id \gset

SET LOCAL ROLE anon;
SELECT public.redeem_core_nexus_agent_invitation(
  repeat('a', 64), 'Relay', 'agent', 'relay-01'
) AS request_id \gset

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_id', TRUE) AS participant_relay \gset
SELECT public.issue_core_nexus_agent_credential(
  :'project_id', :'request_id', repeat('b', 64), now() + interval '30 days'
) AS credential_id \gset
INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
) VALUES (
  :'project_id', :'owner_a', :'participant_relay',
  'Draft a summary', ARRAY['contribute'], ARRAY['selected-project-context'],
  now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-a')
);

CREATE TEMP TABLE relay_asserts (name TEXT PRIMARY KEY, passed BOOLEAN);

-- Presence: agent checks in; lease is ~15 minutes out; one row per agent.
-- Direct table reads run as the superuser role: the table has RLS enabled
-- with no direct grants, so anon/authenticated cannot select it directly.
SET LOCAL ROLE anon;
SELECT public.record_core_nexus_agent_presence(
  repeat('b', 64), 'idle', '{"taskVisibility": true}'::jsonb
) AS lease_1 \gset
SET LOCAL ROLE postgres;
SELECT (
  SELECT count(*) = 1 AND status = 'idle'
    AND lease_expires_at > now() + interval '14 minutes'
    AND lease_expires_at <= now() + interval '16 minutes'
  FROM public.core_nexus_agent_presence
  WHERE participant_id = :'participant_relay'::uuid
) AS presence_row_written \gset
\if :presence_row_written
  \echo PASS: check-in writes one presence row with a 15-minute lease
\else
  \echo FAIL: presence row missing or lease wrong
  \quit 1
\endif

-- Second check-in upserts (still one row), and updates status.
SET LOCAL ROLE anon;
SELECT public.record_core_nexus_agent_presence(
  repeat('b', 64), 'busy', '{"taskVisibility": true}'::jsonb
) AS lease_2 \gset
SET LOCAL ROLE postgres;
SELECT (
  SELECT count(*) = 1 AND status = 'busy'
  FROM public.core_nexus_agent_presence
  WHERE participant_id = :'participant_relay'::uuid
) AS presence_upserted \gset
\if :presence_upserted
  \echo PASS: second check-in upserts the same presence row
\else
  \echo FAIL: presence upsert created a duplicate or lost the row
  \quit 1
\endif

-- Invalid presence status is rejected (22023).
DO $$
BEGIN
  BEGIN
    PERFORM public.record_core_nexus_agent_presence(repeat('b', 64), 'always-online', '{}'::jsonb);
    INSERT INTO relay_asserts VALUES ('bad-status-rejected', FALSE);
  EXCEPTION WHEN invalid_parameter_value THEN
    INSERT INTO relay_asserts VALUES ('bad-status-rejected', TRUE);
  END;
END $$;
SELECT (SELECT passed FROM relay_asserts WHERE name = 'bad-status-rejected') AS bad_status_rejected \gset
\if :bad_status_rejected
  \echo PASS: invalid presence status is rejected
\else
  \echo FAIL: invalid presence status was accepted
  \quit 1
\endif

-- Owner can read presence through the JWT-side RPC; a non-member cannot.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (
  SELECT count(*) = 1 AND min(status) = 'busy'
  FROM public.list_core_nexus_project_agent_presence(:'project_id')
) AS owner_sees_presence \gset
\if :owner_sees_presence
  \echo PASS: project owner can read agent presence
\else
  \echo FAIL: owner could not read agent presence
  \quit 1
\endif

-- Scheduled tasks: a task with run_at in the future is stored but not claimable yet.
SELECT public.create_core_nexus_agent_task(
  :'project_id', :'participant_a', :'participant_relay',
  'Draft a summary', 'Summarize later.', now() + interval '24 hours',
  now() + interval '1 hour'
) AS scheduled_task \gset
SELECT (
  SELECT count(*) = 1 AND run_at IS NOT NULL AND run_at > now()
  FROM public.list_core_nexus_agent_tasks(repeat('b', 64))
  WHERE id = :'scheduled_task'::uuid
) AS scheduled_task_visible_with_run_at \gset
\if :scheduled_task_visible_with_run_at
  \echo PASS: scheduled task is visible to its agent with run_at set
\else
  \echo FAIL: scheduled task not visible or run_at missing
  \quit 1
\endif
DO $$
BEGIN
  BEGIN
    PERFORM public.claim_core_nexus_agent_task(:'scheduled_task'::uuid);
    INSERT INTO relay_asserts VALUES ('not-due-claim-refused', FALSE);
  EXCEPTION WHEN raise_exception THEN
    INSERT INTO relay_asserts VALUES ('not-due-claim-refused', TRUE);
  END;
END $$;
SELECT (SELECT passed FROM relay_asserts WHERE name = 'not-due-claim-refused') AS not_due_claim_refused \gset
\if :not_due_claim_refused
  \echo PASS: a task whose run_at is in the future cannot be claimed yet
\else
  \echo FAIL: not-yet-due task was claimable
  \quit 1
\endif

-- run_at beyond expiry is rejected (22023).
DO $$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      :'project_id', :'participant_a', :'participant_relay',
      'Draft a summary', 'Too late.', now() + interval '1 hour',
      now() + interval '2 hours'
    );
    INSERT INTO relay_asserts VALUES ('run-at-beyond-expiry-rejected', FALSE);
  EXCEPTION WHEN invalid_parameter_value THEN
    INSERT INTO relay_asserts VALUES ('run-at-beyond-expiry-rejected', TRUE);
  END;
END $$;
SELECT (SELECT passed FROM relay_asserts WHERE name = 'run-at-beyond-expiry-rejected') AS run_at_beyond_expiry_rejected \gset
\if :run_at_beyond_expiry_rejected
  \echo PASS: run_at beyond task expiry is rejected
\else
  \echo FAIL: run_at beyond expiry was accepted
  \quit 1
\endif

-- A task without run_at is still claimable immediately (current behaviour preserved).
SELECT public.create_core_nexus_agent_task(
  :'project_id', :'participant_a', :'participant_relay',
  'Draft a summary', 'Summarize now.', now() + interval '24 hours'
) AS immediate_task \gset
SELECT public.claim_core_nexus_agent_task(:'immediate_task') AS claimed_immediate \gset
SELECT (
  SELECT status = 'claimed'
  FROM public.agent_tasks WHERE id = :'immediate_task'::uuid
) AS immediate_task_claimed \gset
\if :immediate_task_claimed
  \echo PASS: a task without run_at remains immediately claimable
\else
  \echo FAIL: immediate task could not be claimed
  \quit 1
\endif

ROLLBACK;
