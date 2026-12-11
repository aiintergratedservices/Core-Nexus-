\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Shared project') RETURNING id AS shared_project \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Private project') RETURNING id AS private_project \gset
INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
VALUES (:'owner_a', 'human', '11111111-1111-4111-8111-111111111111', 'Owner A')
RETURNING id AS participant_a \gset
SELECT public.register_core_nexus_gateway_participant(
  :'shared_project', 'kortana-gateway', 'Kortana'
) AS gateway_participant_a \gset
SELECT (public.register_core_nexus_gateway_participant(
  :'shared_project', 'kortana-gateway', 'Kortana'
) = :'gateway_participant_a'::uuid) AS stable_gateway_participant \gset
\if :stable_gateway_participant
  \echo PASS: gateway participant registration is stable
\else
  \echo FAIL: gateway participant registration created duplicate identities
  \quit 1
\endif
SELECT (count(*) = 1) AS gateway_membership_created
FROM public.project_memberships
WHERE project_id = :'shared_project' AND participant_id = :'gateway_participant_a'::uuid \gset
\if :gateway_membership_created
  \echo PASS: registered gateway is a project participant
\else
  \echo FAIL: registered gateway was not added to the project
  \quit 1
\endif

SELECT (
  SELECT actor_participant_id = :'participant_a'::uuid
  FROM public.audit_events
  WHERE event_type = 'gateway.participant.registered'
    AND resource_id = :'gateway_participant_a'::uuid
  ORDER BY created_at DESC
  LIMIT 1
) AS gateway_audit_actor_is_human \gset
\if :gateway_audit_actor_is_human
  \echo PASS: gateway registration audit is attributed to its human owner
\else
  \echo FAIL: gateway registration audit actor is incorrect
  \quit 1
\endif

INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'shared_project', :'owner_a', '22222222-2222-4222-8222-222222222222', 'contributor')
RETURNING id AS invite_id \gset

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.ensure_core_nexus_owner() AS owner_b \gset
SELECT public.accept_core_nexus_invitation(:'invite_id', 'Owner B', 'human', NULL) AS participant_b \gset
SELECT public.register_core_nexus_gateway_participant(
  :'shared_project', 'owner-b-gateway', 'Owner B Gateway'
) AS gateway_participant_b \gset
SELECT (count(*) = 1) AS gateway_b_membership_created
FROM public.project_memberships
WHERE project_id = :'shared_project' AND participant_id = :'gateway_participant_b'::uuid \gset
\if :gateway_b_membership_created
  \echo PASS: invited project member can register their own gateway
\else
  \echo FAIL: invited project member could not register their gateway
  \quit 1
\endif

SELECT (
  SELECT actor_participant_id = :'participant_b'::uuid
  FROM public.audit_events
  WHERE event_type = 'gateway.participant.registered'
    AND resource_id = :'gateway_participant_b'::uuid
  ORDER BY created_at DESC
  LIMIT 1
) AS gateway_b_audit_actor_is_human \gset
\if :gateway_b_audit_actor_is_human
  \echo PASS: invited gateway registration is attributed to its human owner
\else
  \echo FAIL: invited gateway registration audit actor is incorrect
  \quit 1
\endif

INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
)
VALUES (
  :'shared_project', :'owner_b', :'gateway_participant_b', 'Use local gateway for project contributions',
  ARRAY['contribute'], ARRAY['selected-project-context'],
  now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-b')
)
RETURNING id AS gateway_delegation_b \gset

INSERT INTO public.messages(project_id, participant_id, kind, content, provenance)
VALUES (
  :'shared_project', :'gateway_participant_b', 'agent', 'Gateway response from owner B personal agent',
  jsonb_build_object('source', 'personal-agent-gateway')
);

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT public.ensure_core_nexus_owner() AS owner_c \gset
DO $gateway_owner$
BEGIN
  BEGIN
    PERFORM public.register_core_nexus_gateway_participant(
      (SELECT id FROM public.projects WHERE name = 'Shared project'),
      'unauthorized-gateway', 'Unauthorized Gateway'
    );
    RAISE EXCEPTION 'A non-member registered a gateway in another owner project';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: non-member cannot register a gateway participant';
  END;
END
$gateway_owner$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('test.private_project', :'private_project', true);
DO $$
DECLARE
  changed_rows INTEGER;
BEGIN
  UPDATE public.project_memberships
  SET project_id = current_setting('test.private_project')::uuid
  WHERE project_id = (SELECT id FROM public.projects WHERE name = 'Shared project')
    AND participant_id = (SELECT id FROM public.participants
      WHERE external_subject = '22222222-2222-4222-8222-222222222222');
  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  IF changed_rows <> 0 THEN
    RAISE EXCEPTION 'A participant owner changed their membership into another project';
  END IF;
END
$$;
SELECT (count(*) = 1) AS shared_project_visible FROM public.projects WHERE id = :'shared_project' \gset
\if :shared_project_visible
  \echo 'PASS: invited owner can see the shared project'
\else
  \echo 'FAIL: invited owner cannot see the shared project'
  \quit 1
\endif
SELECT (count(*) = 0) AS private_project_hidden FROM public.projects WHERE id = :'private_project' \gset
\if :private_project_hidden
  \echo 'PASS: invited owner cannot see another private project'
\else
  \echo 'FAIL: private project leaked across owners'
  \quit 1
\endif

INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'shared_project', :'participant_b', 'human', 'Owner B contribution');

DO $actor_kind$
BEGIN
  BEGIN
    INSERT INTO public.messages(project_id, participant_id, kind, content)
    VALUES (
      (SELECT id FROM public.projects WHERE name = 'Shared project'),
      (SELECT id FROM public.participants
        WHERE external_subject = '22222222-2222-4222-8222-222222222222'),
      'coordinator', 'Client must not impersonate coordinator'
    );
    RAISE EXCEPTION 'Authenticated participant unexpectedly wrote a coordinator message';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: coordinator/system messages are not client-writable';
  END;
END
$actor_kind$;
INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
VALUES (:'owner_b', 'agent', 'owner-b-agent-1', 'Owner B Agent')
RETURNING id AS agent_b \gset

DO $$
BEGIN
  BEGIN
    INSERT INTO public.messages(project_id, participant_id, kind, content)
    VALUES (
      (SELECT id FROM public.projects WHERE name = 'Shared project'),
      (SELECT id FROM public.participants WHERE external_subject = 'owner-b-agent-1'),
      'agent', 'Must be denied before delegation'
    );
    RAISE EXCEPTION 'Agent message unexpectedly succeeded without a delegation';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: agent contribution denied without delegation';
  END;
END
$$;

INSERT INTO public.delegations(
  project_id, owner_id, subject_participant_id, purpose, allowed_actions,
  data_references, expires_at, consent_receipt
)
VALUES (
  :'shared_project', :'owner_b', :'agent_b', 'Contribute to this shared project',
  ARRAY['contribute'], ARRAY['selected-project-context'],
  now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-b')
)
RETURNING id AS delegation_b \gset

INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'shared_project', :'agent_b', 'agent', 'Approved agent contribution');

UPDATE public.delegations SET revoked_at = now() WHERE id = :'delegation_b';
DO $$
BEGIN
  BEGIN
    INSERT INTO public.messages(project_id, participant_id, kind, content)
    VALUES (
      (SELECT id FROM public.projects WHERE name = 'Shared project'),
      (SELECT id FROM public.participants WHERE external_subject = 'owner-b-agent-1'),
      'agent', 'Must be denied after revocation'
    );
    RAISE EXCEPTION 'Agent message unexpectedly succeeded after revocation';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: revoked delegation blocks subsequent agent contributions';
  END;
END
$$;

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT public.ensure_core_nexus_owner();
SELECT (count(*) = 0) AS outsider_sees_nothing FROM public.projects WHERE id = :'shared_project' \gset
\if :outsider_sees_nothing
  \echo 'PASS: unrelated third account sees no project data'
\else
  \echo 'FAIL: unrelated account can see shared project'
  \quit 1
\endif
ROLLBACK;
