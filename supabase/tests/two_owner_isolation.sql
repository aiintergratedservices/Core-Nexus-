-- Two-owner permission and isolation end-to-end test.
--
-- Goes beyond the existing per-feature SQL checks (rls_multi_owner,
-- agent_task_queue, multi_agent_room_invitations, agent_task_checkpoints,
-- core_nexus_agent_identity_broker) by running one continuous two-owner
-- scenario: owner A vs owner B, plus outsider C, across project/room/message/
-- task access, invitation flows, credential scoping, negative cases (guessed
-- IDs, cross-owner reads/writes, revoked credentials), and the Realtime
-- publication membership that the live run verifies with a real subscription.
--
-- Blueprint: Core Nexus Master Product Blueprint SS24-SS27 (identity,
-- permission model, security requirements, transparency) and SS46 Phase 1
-- acceptance: "One owner cannot access another owner's private project data."
--
-- Run in CI by .github/workflows/supabase-security-ci.yml against the
-- isolated postgres:16 service (same auth shim as the other SQL tests).
-- Everything runs inside one transaction and rolls back: no test data
-- persists. Live execution against the deployed backend (real Auth users,
-- real Realtime subscriptions) is a separate procedure in
-- docs/TWO-OWNER-E2E.md and is blocked on a deploy.
\set ON_ERROR_STOP on
BEGIN;

-- Realtime publication membership is only meaningful where Supabase owns the
-- publication; in the isolated postgres:16 CI service it does not exist, so
-- this check is conditional. A live Realtime subscription check is part of
-- docs/TWO-OWNER-E2E.md (blocked on a deploy).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages') THEN
      RAISE EXCEPTION 'messages table is not in the supabase_realtime publication';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'agent_tasks') THEN
      RAISE EXCEPTION 'agent_tasks table is not in the supabase_realtime publication';
    END IF;
    RAISE NOTICE 'PASS: messages and agent_tasks are published for Realtime';
  ELSE
    RAISE NOTICE 'SKIP: supabase_realtime publication absent in isolated postgres (live Realtime check only)';
  END IF;
END
$$;

SET LOCAL ROLE authenticated;

-- Owner A: one private project, one shared project, and private content in
-- the private project (message, voice session/consent, gateway, agent,
-- delegation) that B must never see.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
SELECT public.ensure_core_nexus_participant('Owner A') AS participant_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Private A') RETURNING id AS private_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Shared AB') RETURNING id AS shared_ab \gset
INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'private_a', :'participant_a', 'human', 'Private A secret');
INSERT INTO public.voice_sessions(project_id, created_by)
VALUES (:'private_a', :'owner_a') RETURNING id AS voice_a \gset
INSERT INTO public.voice_consents(session_id, participant_id, transcription, translation, synthesis, voice_preserving_dubbing)
VALUES (:'voice_a', :'participant_a', true, false, false, false);
INSERT INTO public.gateways(owner_id, display_name, origin, contract_version, capabilities)
VALUES (:'owner_a', 'A Gateway', 'https://example.invalid', '1.0', '{}'::jsonb) RETURNING id AS gateway_a \gset
INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
VALUES (:'owner_a', 'agent', 'owner-a-agent-1', 'Owner A Agent') RETURNING id AS agent_a \gset
INSERT INTO public.delegations(project_id, owner_id, subject_participant_id, purpose, allowed_actions, data_references, expires_at, consent_receipt)
VALUES (:'private_a', :'owner_a', :'agent_a', 'Private A work', ARRAY['contribute'], ARRAY['private-a-context'], now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-a'))
RETURNING id AS delegation_a \gset
-- A's agent in the shared project, delegated by A for one exact purpose.
INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
VALUES (:'owner_a', 'agent', 'owner-a-agent-shared', 'Owner A Shared Agent') RETURNING id AS agent_a_shared \gset
INSERT INTO public.delegations(project_id, owner_id, subject_participant_id, purpose, allowed_actions, data_references, expires_at, consent_receipt)
VALUES (:'shared_ab', :'owner_a', :'agent_a_shared', 'Contribute to this shared project', ARRAY['contribute'], ARRAY['selected-project-context'], now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-a'));

-- Invite Owner B to the shared project only. A second invitation, addressed
-- to C, is used for the wrong-invitee negative case below.
INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'shared_ab', :'owner_a', '22222222-2222-4222-8222-222222222222', 'contributor') RETURNING id AS invite_b \gset
INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
VALUES (:'shared_ab', :'owner_a', '33333333-3333-4333-8333-333333333333', 'contributor') RETURNING id AS invite_c \gset

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.ensure_core_nexus_owner() AS owner_b \gset
SELECT public.ensure_core_nexus_participant('Owner B') AS participant_b \gset
SELECT public.accept_core_nexus_invitation(:'invite_b', 'Owner B', 'human', NULL) AS accepted_b \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_b', 'Private B') RETURNING id AS private_b \gset
INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'private_b', :'participant_b', 'human', 'Private B secret');
SELECT public.register_core_nexus_gateway_participant(:'shared_ab', 'owner-b-gateway', 'Owner B Gateway') AS gateway_b \gset
INSERT INTO public.delegations(project_id, owner_id, subject_participant_id, purpose, allowed_actions, data_references, expires_at, consent_receipt)
VALUES (:'shared_ab', :'owner_b', :'gateway_b', 'Contribute to this shared project', ARRAY['contribute'], ARRAY['selected-project-context'], now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-b'))
RETURNING id AS delegation_b \gset

-- Room invitations and one individual credential per agent identity.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_room_invitation(:'shared_ab', repeat('a', 64), 'contributor', now() + interval '1 day') AS room_inv_a \gset
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.redeem_core_nexus_room_invitation(repeat('a', 64), 'Owner B Agent', 'agent', 'owner-b-agent-1') AS request_b \gset
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.review_core_nexus_room_join_request(:'shared_ab', :'request_b', TRUE) AS participant_b_agent \gset
SELECT public.issue_core_nexus_agent_credential(:'shared_ab', :'request_b', repeat('b', 64), now() + interval '30 days') AS credential_b \gset

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.create_core_nexus_room_invitation(:'private_b', repeat('f', 64), 'contributor', now() + interval '1 day') AS room_inv_b \gset
SELECT public.redeem_core_nexus_room_invitation(repeat('f', 64), 'Owner B Private Agent', 'agent', 'owner-b-private-agent') AS request_b_priv \gset
SELECT public.review_core_nexus_room_join_request(:'private_b', :'request_b_priv', TRUE) AS participant_b_priv \gset
SELECT public.issue_core_nexus_agent_credential(:'private_b', :'request_b_priv', repeat('c', 64), now() + interval '30 days') AS credential_b_priv \gset

-- Observer invitation on the shared project; the observer redeems through
-- the anon agent path (no Supabase Auth account) and gets read-only scope.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_room_invitation(:'shared_ab', repeat('9', 64), 'observer', now() + interval '1 day') AS room_inv_obs \gset
SET LOCAL ROLE anon;
SELECT public.redeem_core_nexus_agent_invitation(repeat('9', 64), 'Observer Agent', 'agent', 'observer-agent-1') AS request_obs \gset
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.review_core_nexus_room_join_request(:'shared_ab', :'request_obs', TRUE) AS participant_obs \gset
SELECT public.issue_core_nexus_agent_credential(:'shared_ab', :'request_obs', repeat('e', 64), now() + interval '30 days') AS credential_obs \gset

-- Outsider C has an owner identity but no membership anywhere.
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT public.ensure_core_nexus_owner() AS owner_c \gset
SELECT public.ensure_core_nexus_participant('Owner C') AS participant_c \gset

-- Shared conversation: one human message each, plus B's agent via credential.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'shared_ab', :'participant_a', 'human', 'Shared hello from A');
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
INSERT INTO public.messages(project_id, participant_id, kind, content)
VALUES (:'shared_ab', :'participant_b', 'human', 'Shared hello from B');
SET LOCAL ROLE anon;
SELECT public.post_core_nexus_agent_message(repeat('b', 64), 'Agent B here') AS agent_msg_b \gset
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (count(*) = 1) AS agent_msg_attributed
FROM public.messages WHERE id = :'agent_msg_b'::uuid AND project_id = :'shared_ab'::uuid AND participant_id = :'participant_b_agent'::uuid AND kind = 'agent' \gset
\if :agent_msg_attributed
  \echo PASS: agent message is attributed to its own participant in its own project
\else
  \echo FAIL: agent message attribution or project is wrong
  \quit 1
\endif

-- ---------------------------------------------------------------------------
-- Read isolation: what each owner can and cannot see.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT (count(*) = 1) AS b_sees_shared FROM public.projects WHERE id = :'shared_ab' \gset
\if :b_sees_shared
  \echo PASS: invited owner can see the shared project
\else
  \echo FAIL: invited owner cannot see the shared project
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a FROM public.projects WHERE id = :'private_a' \gset
\if :b_no_private_a
  \echo PASS: invited owner cannot see the other private project
\else
  \echo FAIL: private project leaked across owners
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_msgs FROM public.messages WHERE project_id = :'private_a' \gset
\if :b_no_private_a_msgs
  \echo PASS: invited owner cannot read the other private project messages
\else
  \echo FAIL: private project messages leaked across owners
  \quit 1
\endif
SELECT (count(*) = 3) AS b_sees_shared_msgs FROM public.messages WHERE project_id = :'shared_ab' \gset
\if :b_sees_shared_msgs
  \echo PASS: invited owner can read the shared room transcript
\else
  \echo FAIL: shared room transcript is incomplete for the invited owner
  \quit 1
\endif
SELECT (count(*) = 1) AS b_sees_own_delegation_only
FROM public.delegations WHERE project_id = :'shared_ab' \gset
\if :b_sees_own_delegation_only
  \echo PASS: project member sees only their own delegation in the shared project
\else
  \echo FAIL: delegation rows leaked across owners in the shared project
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_delegations FROM public.delegations WHERE project_id = :'private_a' \gset
\if :b_no_private_a_delegations
  \echo PASS: invited owner cannot read the other private project delegations
\else
  \echo FAIL: private project delegations leaked across owners
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_gateways FROM public.gateways WHERE id = :'gateway_a' \gset
\if :b_no_private_a_gateways
  \echo PASS: invited owner cannot read the other owner gateway
\else
  \echo FAIL: gateway row leaked across owners
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_voice FROM public.voice_sessions WHERE id = :'voice_a' \gset
\if :b_no_private_a_voice
  \echo PASS: invited owner cannot read the other private voice session
\else
  \echo FAIL: private voice session leaked across owners
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_consents FROM public.voice_consents WHERE session_id = :'voice_a' \gset
\if :b_no_private_a_consents
  \echo PASS: invited owner cannot read the other private voice consents
\else
  \echo FAIL: private voice consents leaked across owners
  \quit 1
\endif
SELECT (count(*) = 0) AS b_no_private_a_audit FROM public.audit_events WHERE project_id = :'private_a' \gset
\if :b_no_private_a_audit
  \echo PASS: invited owner cannot read the other private project audit events
\else
  \echo FAIL: private project audit events leaked across owners
  \quit 1
\endif
SELECT (count(*) >= 1) AS b_sees_shared_audit FROM public.audit_events WHERE project_id = :'shared_ab' \gset
\if :b_sees_shared_audit
  \echo PASS: invited owner can read their own shared project audit events
\else
  \echo FAIL: invited owner cannot read their own shared project audit events
  \quit 1
\endif

SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (count(*) = 0) AS a_no_private_b FROM public.projects WHERE id = :'private_b' \gset
\if :a_no_private_b
  \echo PASS: project owner cannot see the other private project
\else
  \echo FAIL: private project leaked to the other owner
  \quit 1
\endif
SELECT (count(*) = 0) AS a_no_private_b_msgs FROM public.messages WHERE project_id = :'private_b' \gset
\if :a_no_private_b_msgs
  \echo PASS: project owner cannot read the other private project messages
\else
  \echo FAIL: private project messages leaked to the other owner
  \quit 1
\endif
SELECT (count(*) = 2) AS a_sees_shared_delegations FROM public.delegations WHERE project_id = :'shared_ab' \gset
\if :a_sees_shared_delegations
  \echo PASS: project owner sees both delegations in their own shared project
\else
  \echo FAIL: project owner delegation visibility is wrong
  \quit 1
\endif

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT (count(*) = 0) AS c_sees_no_projects FROM public.projects \gset
\if :c_sees_no_projects
  \echo PASS: unrelated third account sees no projects
\else
  \echo FAIL: unrelated account can see project data
  \quit 1
\endif
SELECT (count(*) = 0) AS c_sees_no_messages FROM public.messages \gset
\if :c_sees_no_messages
  \echo PASS: unrelated third account sees no messages
\else
  \echo FAIL: unrelated account can see message data
  \quit 1
\endif
SELECT (count(*) = 0) AS c_sees_no_tasks FROM public.agent_tasks \gset
\if :c_sees_no_tasks
  \echo PASS: unrelated third account sees no agent tasks
\else
  \echo FAIL: unrelated account can see agent task data
  \quit 1
\endif

-- ---------------------------------------------------------------------------
-- Credential scoping (anon role): each cnx_agent_ credential only ever
-- resolves to its own project, and only with its own scopes.
-- ---------------------------------------------------------------------------
SET LOCAL ROLE anon;
SELECT (NOT EXISTS (SELECT 1 FROM public.list_core_nexus_agent_messages(repeat('b', 64)) WHERE project_id <> :'shared_ab'::uuid)) AS a_cred_scoped \gset
\if :a_cred_scoped
  \echo PASS: shared-project credential lists only its own project messages
\else
  \echo FAIL: shared-project credential leaked another project messages
  \quit 1
\endif
SELECT ((SELECT count(*) FROM public.list_core_nexus_agent_messages(repeat('b', 64))) >= 3) AS a_cred_sees_shared \gset
\if :a_cred_sees_shared
  \echo PASS: shared-project credential can read its own room transcript
\else
  \echo FAIL: shared-project credential cannot read its own room transcript
  \quit 1
\endif
SELECT (NOT EXISTS (SELECT 1 FROM public.list_core_nexus_agent_messages(repeat('c', 64)) WHERE project_id <> :'private_b'::uuid)) AS b_cred_scoped \gset
\if :b_cred_scoped
  \echo PASS: private-project credential lists only its own project messages
\else
  \echo FAIL: private-project credential leaked another project messages
  \quit 1
\endif
SELECT ((SELECT count(*) FROM public.list_core_nexus_agent_messages(repeat('c', 64))) = 1) AS b_cred_sees_private_b \gset
\if :b_cred_sees_private_b
  \echo PASS: private-project credential can read its own room transcript
\else
  \echo FAIL: private-project credential cannot read its own room transcript
  \quit 1
\endif
SELECT (NOT EXISTS (SELECT 1 FROM public.list_core_nexus_agent_messages(repeat('e', 64)) WHERE project_id <> :'shared_ab'::uuid)) AS obs_cred_scoped \gset
\if :obs_cred_scoped
  \echo PASS: observer credential lists only its own project messages
\else
  \echo FAIL: observer credential leaked another project messages
  \quit 1
\endif
SELECT (count(*) = 1) AS obs_cred_read_only
FROM public.authenticate_core_nexus_agent(repeat('e', 64))
WHERE scopes = ARRAY['room.read']::text[] \gset
\if :obs_cred_read_only
  \echo PASS: observer credential carries read-only scope
\else
  \echo FAIL: observer credential scope is wrong
  \quit 1
\endif
SELECT (count(*) = 1) AS contrib_cred_scopes
FROM public.authenticate_core_nexus_agent(repeat('b', 64))
WHERE scopes = ARRAY['room.read', 'room.message.write']::text[] \gset
\if :contrib_cred_scopes
  \echo PASS: contributor credential carries read + write scopes
\else
  \echo FAIL: contributor credential scope is wrong
  \quit 1
\endif
SELECT (count(*) = 0) AS unknown_cred_empty FROM public.authenticate_core_nexus_agent(repeat('d', 64)) \gset
\if :unknown_cred_empty
  \echo PASS: guessed credential hash authenticates to nothing
\else
  \echo FAIL: guessed credential hash unexpectedly authenticated
  \quit 1
\endif

DO $observer_post$
BEGIN
  BEGIN
    PERFORM public.post_core_nexus_agent_message(repeat('e', 64), 'Observer must not write');
    RAISE EXCEPTION 'Observer credential unexpectedly posted a message';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: observer credential cannot post room messages';
  END;
END
$observer_post$;
DO $unknown_post$
BEGIN
  BEGIN
    PERFORM public.post_core_nexus_agent_message(repeat('d', 64), 'Guessed credential must not write');
    RAISE EXCEPTION 'Guessed credential unexpectedly posted a message';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: guessed credential cannot post room messages';
  END;
END
$unknown_post$;
DO $unknown_list$
BEGIN
  BEGIN
    PERFORM public.list_core_nexus_agent_messages(repeat('d', 64));
    RAISE EXCEPTION 'Guessed credential unexpectedly listed messages';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: guessed credential cannot list room messages';
  END;
END
$unknown_list$;
SET LOCAL ROLE authenticated;

-- ---------------------------------------------------------------------------
-- Credential revocation: only the owning project owner can revoke, and
-- revocation is immediate for subsequent requests.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('test.private_b', :'private_b', true);
SELECT set_config('test.credential_b_priv', :'credential_b_priv', true);
DO $cross_revoke$
BEGIN
  BEGIN
    PERFORM public.revoke_core_nexus_agent_credential(
      current_setting('test.private_b')::uuid,
      current_setting('test.credential_b_priv')::uuid
    );
    RAISE EXCEPTION 'Non-owner unexpectedly revoked another owner agent credential';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: only the project owner can revoke an agent credential';
  END;
END
$cross_revoke$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.revoke_core_nexus_agent_credential(:'private_b', :'credential_b_priv') AS revoked_b_priv \gset
\if :revoked_b_priv
  \echo PASS: project owner can revoke their own agent credential
\else
  \echo FAIL: project owner could not revoke their own agent credential
  \quit 1
\endif
SELECT (public.revoke_core_nexus_agent_credential(:'private_b', :'credential_b_priv') = false) AS second_revoke_false \gset
\if :second_revoke_false
  \echo PASS: revoking an already-revoked credential reports false, not an error
\else
  \echo FAIL: second revocation did not report false
  \quit 1
\endif
SET LOCAL ROLE anon;
SELECT (count(*) = 0) AS revoked_empty FROM public.authenticate_core_nexus_agent(repeat('c', 64)) \gset
\if :revoked_empty
  \echo PASS: revoked credential can no longer authenticate
\else
  \echo FAIL: revoked credential remained valid
  \quit 1
\endif
DO $revoked_post$
BEGIN
  BEGIN
    PERFORM public.post_core_nexus_agent_message(repeat('c', 64), 'Revoked credential must not write');
    RAISE EXCEPTION 'Revoked credential unexpectedly posted a message';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: revoked credential cannot post room messages';
  END;
END
$revoked_post$;
SET LOCAL ROLE authenticated;

-- ---------------------------------------------------------------------------
-- Cross-owner write denials (as B against A's private project, and direct
-- credential/invitation tables that must never be client-readable).
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('test.private_a', :'private_a', true);
SELECT set_config('test.shared_ab', :'shared_ab', true);
SELECT set_config('test.agent_a', :'agent_a', true);
SELECT set_config('test.participant_b', :'participant_b', true);
SELECT set_config('test.owner_b', :'owner_b', true);
SELECT set_config('test.voice_a', :'voice_a', true);
SELECT set_config('test.invite_c', :'invite_c', true);
SELECT set_config('test.room_inv_a', :'room_inv_a', true);
SELECT set_config('test.request_obs', :'request_obs', true);
DO $cross_msg_write$
BEGIN
  BEGIN
    INSERT INTO public.messages(project_id, participant_id, kind, content)
    VALUES (current_setting('test.private_a')::uuid, current_setting('test.participant_b')::uuid, 'human', 'Must be denied');
    RAISE EXCEPTION 'Cross-owner message write unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: cross-owner message write into a private project is denied';
  END;
END
$cross_msg_write$;
DO $cross_project_update$
DECLARE
  changed_rows INTEGER;
BEGIN
  UPDATE public.projects SET name = 'Hijacked'
  WHERE id = current_setting('test.private_a')::uuid;
  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  IF changed_rows <> 0 THEN
    RAISE EXCEPTION 'Cross-owner project update unexpectedly changed rows';
  END IF;
  RAISE NOTICE 'PASS: cross-owner project update changes no rows';
END
$cross_project_update$;
DO $cross_project_delete$
DECLARE
  changed_rows INTEGER;
BEGIN
  DELETE FROM public.projects WHERE id = current_setting('test.private_a')::uuid;
  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  IF changed_rows <> 0 THEN
    RAISE EXCEPTION 'Cross-owner project delete unexpectedly removed rows';
  END IF;
  RAISE NOTICE 'PASS: cross-owner project delete removes no rows';
END
$cross_project_delete$;
DO $cross_delegation_write$
BEGIN
  BEGIN
    INSERT INTO public.delegations(project_id, owner_id, subject_participant_id, purpose, allowed_actions, data_references, expires_at, consent_receipt)
    VALUES (
      current_setting('test.private_a')::uuid,
      current_setting('test.owner_b')::uuid,
      current_setting('test.agent_a')::uuid, 'Hijacked purpose', ARRAY['contribute'],
      ARRAY['private-a-context'], now() + interval '1 day', jsonb_build_object('approvedBy', 'owner-b')
    );
    RAISE EXCEPTION 'Cross-owner delegation write unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: cross-owner delegation write into a private project is denied';
  END;
END
$cross_delegation_write$;
DO $cross_membership_insert$
BEGIN
  BEGIN
    INSERT INTO public.project_memberships(project_id, participant_id, role)
    VALUES (current_setting('test.private_a')::uuid, current_setting('test.participant_b')::uuid, 'contributor');
    RAISE EXCEPTION 'Cross-owner membership insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: cross-owner cannot add themselves to a private project';
  END;
END
$cross_membership_insert$;
DO $cross_membership_move$
DECLARE
  changed_rows INTEGER;
BEGIN
  UPDATE public.project_memberships
  SET project_id = current_setting('test.private_a')::uuid
  WHERE project_id = current_setting('test.shared_ab')::uuid
    AND participant_id = current_setting('test.participant_b')::uuid;
  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  IF changed_rows <> 0 THEN
    RAISE EXCEPTION 'Cross-owner membership move unexpectedly changed rows';
  END IF;
  RAISE NOTICE 'PASS: cross-owner cannot move their membership into a private project';
END
$cross_membership_move$;
DO $cross_invitation_insert$
BEGIN
  BEGIN
    INSERT INTO public.project_invitations(project_id, invited_by_owner_id, invitee_auth_subject, role)
    VALUES (
      current_setting('test.private_a')::uuid,
      current_setting('test.owner_b')::uuid,
      '33333333-3333-4333-8333-333333333333', 'contributor'
    );
    RAISE EXCEPTION 'Cross-owner invitation insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: cross-owner cannot invite into a private project';
  END;
END
$cross_invitation_insert$;
DO $cross_voice_consent$
BEGIN
  BEGIN
    INSERT INTO public.voice_consents(session_id, participant_id, transcription, translation, synthesis, voice_preserving_dubbing)
    VALUES (
      current_setting('test.voice_a')::uuid,
      current_setting('test.participant_b')::uuid, true, false, false, false
    );
    RAISE EXCEPTION 'Cross-owner voice consent write unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: cross-owner cannot write voice consent for a private session';
  END;
END
$cross_voice_consent$;
DO $cred_table_hidden$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.core_nexus_agent_credentials;
    RAISE EXCEPTION 'Authenticated owner unexpectedly read credential hashes';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: agent credential hashes are not directly readable';
  END;
END
$cred_table_hidden$;
DO $room_inv_table_hidden$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.project_room_invitations;
    RAISE EXCEPTION 'Authenticated owner unexpectedly read room invitation hashes';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: room invitation hashes are not directly readable';
  END;
END
$room_inv_table_hidden$;
DO $join_req_table_hidden$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.project_room_join_requests;
    RAISE EXCEPTION 'Authenticated owner unexpectedly read join requests directly';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: room join requests are not directly readable';
  END;
END
$join_req_table_hidden$;

-- Invitation-flow negatives (as B against A's project and invitations).
DO $wrong_invitee$
BEGIN
  BEGIN
    PERFORM public.accept_core_nexus_invitation(
      current_setting('test.invite_c')::uuid, 'Owner B', 'human', NULL
    );
    RAISE EXCEPTION 'Invitation addressed to another owner was unexpectedly accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Invitation not found for this authenticated owner' THEN RAISE; END IF;
    RAISE NOTICE 'PASS: an invitation addressed to another owner cannot be accepted';
  END;
END
$wrong_invitee$;
DO $cross_room_invite_create$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_room_invitation(
      current_setting('test.private_a')::uuid, repeat('8', 64), 'contributor', now() + interval '1 day'
    );
    RAISE EXCEPTION 'Cross-owner room invitation creation unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: only the project owner can create a room invitation';
  END;
END
$cross_room_invite_create$;
DO $cross_join_list$
BEGIN
  BEGIN
    PERFORM public.list_core_nexus_room_join_requests(current_setting('test.shared_ab')::uuid);
    RAISE EXCEPTION 'Non-owner unexpectedly listed room join requests';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: only the project owner can list room join requests';
  END;
END
$cross_join_list$;
DO $cross_join_review$
BEGIN
  BEGIN
    PERFORM public.review_core_nexus_room_join_request(
      current_setting('test.shared_ab')::uuid,
      current_setting('test.request_obs')::uuid, TRUE
    );
    RAISE EXCEPTION 'Non-owner unexpectedly reviewed a room join request';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: only the project owner can review room join requests';
  END;
END
$cross_join_review$;
DO $cross_room_invite_revoke$
BEGIN
  BEGIN
    PERFORM public.revoke_core_nexus_room_invitation(
      current_setting('test.shared_ab')::uuid,
      current_setting('test.room_inv_a')::uuid
    );
    RAISE EXCEPTION 'Non-owner unexpectedly revoked a room invitation';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: only the project owner can revoke a room invitation';
  END;
END
$cross_room_invite_revoke$;

-- Guessed IDs: random UUIDs must behave exactly like another owner's real IDs.
SELECT (count(*) = 0) AS guessed_project_msgs
FROM public.messages WHERE project_id = '99999999-9999-4999-8999-999999999999'::uuid \gset
\if :guessed_project_msgs
  \echo PASS: guessed project id returns no messages
\else
  \echo FAIL: guessed project id returned messages
  \quit 1
\endif
DO $guessed_invite_accept$
BEGIN
  BEGIN
    PERFORM public.accept_core_nexus_invitation(
      '99999999-9999-4999-8999-999999999999'::uuid, 'Owner B', 'human', NULL
    );
    RAISE EXCEPTION 'Guessed invitation id was unexpectedly accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Invitation not found for this authenticated owner' THEN RAISE; END IF;
    RAISE NOTICE 'PASS: guessed invitation id cannot be accepted';
  END;
END
$guessed_invite_accept$;
SELECT set_config('test.participant_a', :'participant_a', true);
SELECT set_config('test.gateway_b', :'gateway_b', true);
DO $guessed_task_create$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      '99999999-9999-4999-8999-999999999999'::uuid,
      current_setting('test.participant_b')::uuid,
      current_setting('test.gateway_b')::uuid,
      'Contribute to this shared project', 'Guessed project task.', now() + interval '12 hours'
    );
    RAISE EXCEPTION 'Task for a guessed project unexpectedly queued';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: task creation for a guessed project is denied';
  END;
END
$guessed_task_create$;
DO $guessed_task_claim$
BEGIN
  BEGIN
    PERFORM public.claim_core_nexus_agent_task('99999999-9999-4999-8999-999999999999'::uuid);
    RAISE EXCEPTION 'Guessed task id was unexpectedly claimed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> 'P0002' THEN RAISE; END IF;
    RAISE NOTICE 'PASS: guessed task id cannot be claimed';
  END;
END
$guessed_task_claim$;
DO $cross_task_create_private$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      current_setting('test.private_a')::uuid,
      current_setting('test.participant_b')::uuid,
      current_setting('test.gateway_b')::uuid,
      'Contribute to this shared project', 'Cross-owner private task.', now() + interval '12 hours'
    );
    RAISE EXCEPTION 'Task in another owner private project unexpectedly queued';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: task creation in another owner private project is denied';
  END;
END
$cross_task_create_private$;
SELECT set_config('test.agent_a_shared', :'agent_a_shared', true);
DO $unapproved_purpose_task$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      current_setting('test.shared_ab')::uuid,
      current_setting('test.participant_b')::uuid,
      current_setting('test.agent_a_shared')::uuid,
      'Unapproved purpose', 'No delegation covers this purpose.', now() + interval '12 hours'
    );
    RAISE EXCEPTION 'Task with an unapproved purpose unexpectedly queued';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: task creation without an approved purpose is denied';
  END;
END
$unapproved_purpose_task$;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('test.participant_c', :'participant_c', true);
DO $outsider_task_create$
BEGIN
  BEGIN
    PERFORM public.create_core_nexus_agent_task(
      current_setting('test.shared_ab')::uuid,
      current_setting('test.participant_c')::uuid,
      current_setting('test.gateway_b')::uuid,
      'Contribute to this shared project', 'Outsider task.', now() + interval '12 hours'
    );
    RAISE EXCEPTION 'Outsider unexpectedly queued a task in the shared project';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: outsider cannot queue a task in a project they do not belong to';
  END;
END
$outsider_task_create$;

-- ---------------------------------------------------------------------------
-- Task lifecycle across owners (queued in the shared project by A for B's
-- gateway). Only the target agent owner may claim/complete/fail; only the
-- requester, target owner, or project owner may cancel; only the target
-- owner may checkpoint a claimed task.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.create_core_nexus_agent_task(:'shared_ab', :'participant_a', :'gateway_b', 'Contribute to this shared project', 'Review the proposal and return a concise critique.', now() + interval '12 hours') AS task_1 \gset
SELECT public.create_core_nexus_agent_task(:'shared_ab', :'participant_a', :'gateway_b', 'Contribute to this shared project', 'Second task for checkpoint.', now() + interval '12 hours') AS task_2 \gset
SELECT public.create_core_nexus_agent_task(:'shared_ab', :'participant_a', :'gateway_b', 'Contribute to this shared project', 'Third task for cancel.', now() + interval '12 hours') AS task_3 \gset
SELECT public.create_core_nexus_agent_task(:'shared_ab', :'participant_a', :'gateway_b', 'Contribute to this shared project', 'Fourth task for fail.', now() + interval '12 hours') AS task_5 \gset
SELECT set_config('test.task_1', :'task_1', true);
SELECT set_config('test.task_2', :'task_2', true);
SELECT set_config('test.task_3', :'task_3', true);
SELECT set_config('test.task_5', :'task_5', true);

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
DO $outsider_claim$
BEGIN
  BEGIN
    PERFORM public.claim_core_nexus_agent_task(current_setting('test.task_1')::uuid);
    RAISE EXCEPTION 'Outsider unexpectedly claimed a task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: outsider cannot claim a task';
  END;
END
$outsider_claim$;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
DO $requester_claim$
BEGIN
  BEGIN
    PERFORM public.claim_core_nexus_agent_task(current_setting('test.task_1')::uuid);
    RAISE EXCEPTION 'Requester unexpectedly claimed another owner agent task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: requester cannot claim another owner agent task';
  END;
END
$requester_claim$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.claim_core_nexus_agent_task(:'task_1');
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
DO $requester_complete$
BEGIN
  BEGIN
    PERFORM public.complete_core_nexus_agent_task(current_setting('test.task_1')::uuid, 'Requester must not complete.');
    RAISE EXCEPTION 'Requester unexpectedly completed another owner agent task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: requester cannot complete another owner agent task';
  END;
END
$requester_complete$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.complete_core_nexus_agent_task(:'task_1', 'Owner B agent contribution: concise critique.') AS result_msg_1 \gset
SELECT (status = 'completed' AND result_message_id = :'result_msg_1'::uuid) AS task_1_completed
FROM public.agent_tasks WHERE id = :'task_1' \gset
\if :task_1_completed
  \echo PASS: target agent owner completed the queued task
\else
  \echo FAIL: task completion state or result reference is incorrect
  \quit 1
\endif
SELECT (kind = 'agent' AND participant_id = :'gateway_b'::uuid AND content = 'Owner B agent contribution: concise critique.' AND project_id = :'shared_ab'::uuid) AS task_1_attributed
FROM public.messages WHERE id = :'result_msg_1' \gset
\if :task_1_attributed
  \echo PASS: task output is atomically posted under the target agent identity in the shared project
\else
  \echo FAIL: task output attribution is incorrect
  \quit 1
\endif

-- Checkpoints: B claims task_2, then only B may save; C may not read, A may.
SELECT public.claim_core_nexus_agent_task(:'task_2');
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
DO $requester_checkpoint$
BEGIN
  BEGIN
    PERFORM public.save_core_nexus_agent_task_checkpoint(
      current_setting('test.task_2')::uuid,
      jsonb_build_object('completedWork', 'Reviewed.', 'changedFiles', jsonb_build_array(), 'testCommands', jsonb_build_array('npm run test:api'), 'unresolvedQuestions', '[]'::jsonb, 'risks', '[]'::jsonb, 'nextAction', 'Continue.', 'resumePrompt', 'Resume.', 'status', 'paused')
    );
    RAISE EXCEPTION 'Requester unexpectedly saved a checkpoint for another owner agent task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: requester cannot checkpoint another owner agent task';
  END;
END
$requester_checkpoint$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.save_core_nexus_agent_task_checkpoint(
  :'task_2',
  jsonb_build_object('completedWork', 'Reviewed the proposal.', 'changedFiles', jsonb_build_array('server/src/api.ts'), 'testCommands', jsonb_build_array('npm run test:api'), 'testResults', 'Passed.', 'unresolvedQuestions', '[]'::jsonb, 'risks', '[]'::jsonb, 'nextAction', 'Continue integration tests.', 'resumePrompt', 'Resume task from checkpoint.', 'branch', 'test/two-owner-e2e', 'commitSha', 'abcdef1234567', 'status', 'paused')
) AS checkpoint_2 \gset
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
DO $outsider_checkpoint_read$
BEGIN
  BEGIN
    PERFORM public.get_core_nexus_agent_task_checkpoint(current_setting('test.task_2')::uuid);
    RAISE EXCEPTION 'Outsider unexpectedly read a task checkpoint';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: outsider cannot read a task checkpoint';
  END;
END
$outsider_checkpoint_read$;
DO $outsider_checkpoint_list$
BEGIN
  BEGIN
    PERFORM public.list_core_nexus_project_agent_task_checkpoints(current_setting('test.shared_ab')::uuid);
    RAISE EXCEPTION 'Outsider unexpectedly listed project checkpoints';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: outsider cannot list project checkpoints';
  END;
END
$outsider_checkpoint_list$;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (public.get_core_nexus_agent_task_checkpoint(:'task_2') IS NOT NULL) AS requester_reads_checkpoint \gset
\if :requester_reads_checkpoint
  \echo PASS: task requester can read the checkpoint
\else
  \echo FAIL: task requester cannot read the checkpoint
  \quit 1
\endif
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT (count(*) = 1) AS target_lists_checkpoint
FROM public.list_core_nexus_project_agent_task_checkpoints(:'shared_ab') WHERE task_id = :'task_2'::uuid \gset
\if :target_lists_checkpoint
  \echo PASS: target agent owner can list the project checkpoint
\else
  \echo FAIL: target agent owner cannot list the project checkpoint
  \quit 1
\endif

-- Cancel: outsider may not cancel; the requester may.
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
DO $outsider_cancel$
BEGIN
  BEGIN
    PERFORM public.cancel_core_nexus_agent_task(current_setting('test.task_3')::uuid);
    RAISE EXCEPTION 'Outsider unexpectedly cancelled a task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: outsider cannot cancel a task';
  END;
END
$outsider_cancel$;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.cancel_core_nexus_agent_task(:'task_3');
SELECT (status = 'cancelled') AS task_3_cancelled FROM public.agent_tasks WHERE id = :'task_3' \gset
\if :task_3_cancelled
  \echo PASS: task requester can cancel a queued task
\else
  \echo FAIL: task requester cancellation did not update task state
  \quit 1
\endif

-- Fail: only the target agent owner may fail a claimed task.
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.claim_core_nexus_agent_task(:'task_5');
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
DO $requester_fail$
BEGIN
  BEGIN
    PERFORM public.fail_core_nexus_agent_task(current_setting('test.task_5')::uuid, 'agent_unavailable');
    RAISE EXCEPTION 'Requester unexpectedly failed another owner agent task';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: requester cannot fail another owner agent task';
  END;
END
$requester_fail$;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.fail_core_nexus_agent_task(:'task_5', 'agent_unavailable');
SELECT (status = 'failed' AND failure_code = 'agent_unavailable') AS task_5_failed FROM public.agent_tasks WHERE id = :'task_5' \gset
\if :task_5_failed
  \echo PASS: target agent owner can fail a claimed task with a bounded code
\else
  \echo FAIL: task failure state is incorrect
  \quit 1
\endif

-- Task-list visibility follows project membership.
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT (count(*) = 0) AS c_no_shared_tasks FROM public.agent_tasks WHERE project_id = :'shared_ab' \gset
\if :c_no_shared_tasks
  \echo PASS: outsider sees no shared project tasks
\else
  \echo FAIL: outsider can see shared project tasks
  \quit 1
\endif
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT (count(*) = 4) AS b_sees_shared_tasks FROM public.agent_tasks WHERE project_id = :'shared_ab' \gset
\if :b_sees_shared_tasks
  \echo PASS: project member sees the shared project task queue
\else
  \echo FAIL: project member task queue visibility is wrong
  \quit 1
\endif

-- ---------------------------------------------------------------------------
-- Unauthenticated (anon) role: no direct table access, no owner bootstrap.
-- The JWT subject is cleared first so auth.uid() is NULL for anon.
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
DO $anon_owner$
BEGIN
  BEGIN
    PERFORM public.ensure_core_nexus_owner();
    RAISE EXCEPTION 'Anon unexpectedly bootstrapped an owner';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Authentication is required' THEN RAISE; END IF;
    RAISE NOTICE 'PASS: anon cannot bootstrap an owner identity';
  END;
END
$anon_owner$;
DO $anon_read$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.projects;
    RAISE EXCEPTION 'Anon unexpectedly read project rows directly';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS: anon cannot read project rows directly';
  END;
END
$anon_read$;

ROLLBACK;
