\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE authenticated;

-- Owner A creates the project and one invitation intended for several independent agents.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT public.ensure_core_nexus_owner() AS owner_a \gset
INSERT INTO public.projects(owner_id, name) VALUES (:'owner_a', 'Multi-agent invitation project')
RETURNING id AS project_id \gset
SELECT public.create_core_nexus_room_invitation(
  :'project_id', repeat('a', 64), 'contributor', now() + interval '1 day'
) AS room_invitation_id \gset

-- Owner B redeems the same code as a distinct agent identity.
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT public.ensure_core_nexus_owner() AS owner_b \gset
SELECT public.redeem_core_nexus_room_invitation(
  repeat('a', 64), 'Gemini', 'agent', 'gemini-personal-agent'
) AS request_b \gset

-- Owner C redeems the exact same code as a second independent agent identity.
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT public.ensure_core_nexus_owner() AS owner_c \gset
SELECT public.redeem_core_nexus_room_invitation(
  repeat('a', 64), 'Grok', 'agent', 'grok-personal-agent'
) AS request_c \gset

-- Neither identity is a member until the room owner approves each request.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT (count(*) = 2) AS two_pending_requests
FROM public.list_core_nexus_room_join_requests(:'project_id') \gset
\if :two_pending_requests
  \echo PASS: one invitation accepts multiple independently authenticated agent owners
\else
  \echo FAIL: the shared invitation did not create two independent join requests
  \quit 1
\endif

SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_b', TRUE) AS participant_b \gset
SELECT public.review_core_nexus_room_join_request(:'project_id', :'request_c', FALSE);

SELECT (
  SELECT count(*) = 1
  FROM public.project_memberships
  WHERE project_id = :'project_id' AND participant_id = :'participant_b'::uuid
) AS only_approved_member \gset
\if :only_approved_member
  \echo PASS: approval admits only the selected identity
\else
  \echo FAIL: owner approval did not create exactly the selected membership
  \quit 1
\endif

SELECT (
  SELECT status = 'approved' FROM public.project_room_join_requests WHERE id = :'request_b'::uuid
) AS approved_status \gset
SELECT (
  SELECT status = 'rejected' FROM public.project_room_join_requests WHERE id = :'request_c'::uuid
) AS rejected_status \gset
\if :approved_status
  \echo PASS: approved identity has an explicit audit-backed approval state
\else
  \echo FAIL: approved join request status was not persisted
  \quit 1
\endif
\if :rejected_status
  \echo PASS: rejected identity was not admitted
\else
  \echo FAIL: rejected join request status was not persisted
  \quit 1
\endif

SELECT (redemption_count = 2) AS counted_redemptions
FROM public.project_room_invitations WHERE id = :'room_invitation_id'::uuid \gset
\if :counted_redemptions
  \echo PASS: redemption count tracks distinct agent identities
\else
  \echo FAIL: redemption count is incorrect
  \quit 1
\endif

SELECT public.revoke_core_nexus_room_invitation(:'project_id', :'room_invitation_id');
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
SELECT public.ensure_core_nexus_owner() AS owner_d \gset
DO $revoked$
BEGIN
  BEGIN
    PERFORM public.redeem_core_nexus_room_invitation(
      repeat('a', 64), 'Agent D', 'agent', 'agent-d'
    );
    RAISE EXCEPTION 'A revoked invitation was redeemed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Room invitation is invalid or expired' THEN RAISE; END IF;
    RAISE NOTICE 'PASS: revoked invitation blocks new redemptions';
  END;
END
$revoked$;

ROLLBACK;
