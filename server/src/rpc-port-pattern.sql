-- Port pattern for the 28 Core Nexus RPC functions (Supabase -> plain Postgres).
-- DRAFT — not applied anywhere.
--
-- The mechanical transform, applied to every function that used auth.uid():
--   1. Add p_actor_auth_subject TEXT as the FIRST parameter.
--   2. Replace auth.uid()::text with p_actor_auth_subject.
--   3. Keep SECURITY DEFINER + SET search_path = public, pg_temp.
--   4. The API passes the verified JWT subject on every call; the function
--      never trusts a caller-supplied owner id.
-- Functions that never used auth.uid() (e.g. authenticate_core_nexus_agent)
-- are unchanged.
--
-- Three ported examples follow. The remaining functions follow the same
-- transform; their bodies are unchanged apart from steps 1-2.

-- nexus_private.current_owner_id: was SELECT ... WHERE auth_subject = auth.uid()::text
CREATE OR REPLACE FUNCTION nexus_private.current_owner_id(p_actor_auth_subject TEXT)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT o.id
  FROM public.owners AS o
  WHERE o.auth_subject = p_actor_auth_subject
  LIMIT 1
$$;

-- public.ensure_core_nexus_owner: was INSERT ... VALUES (auth.uid()::text)
CREATE OR REPLACE FUNCTION public.ensure_core_nexus_owner(p_actor_auth_subject TEXT)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;
  INSERT INTO public.owners(auth_subject)
  VALUES (p_actor_auth_subject)
  ON CONFLICT (auth_subject) DO UPDATE SET auth_subject = EXCLUDED.auth_subject
  RETURNING id INTO v_owner_id;
  RETURN v_owner_id;
END
$$;

-- nexus_private.is_project_member: passes the actor through to the helpers
CREATE OR REPLACE FUNCTION nexus_private.is_project_member(
  p_actor_auth_subject TEXT,
  p_project_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    nexus_private.is_project_owner(p_actor_auth_subject, p_project_id)
    OR EXISTS (
      SELECT 1
      FROM public.project_memberships pm
      JOIN public.participants pt ON pt.id = pm.participant_id
      WHERE pm.project_id = p_project_id
        AND pt.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
        AND pm.revoked_at IS NULL
    )
$$;

-- public.authenticate_core_nexus_agent: UNCHANGED. It never used auth.uid();
-- agent credentials are independent of human auth and keep working as-is.
-- (Body reproduced from 20261212000300_core_nexus_agent_identity_broker.sql.)
CREATE OR REPLACE FUNCTION public.authenticate_core_nexus_agent(p_token_hash TEXT)
RETURNS TABLE (
  credential_id UUID,
  project_id UUID,
  participant_id UUID,
  display_name TEXT,
  role TEXT,
  scopes TEXT[],
  expires_at TIMESTAMPTZ
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.id, c.project_id, c.participant_id, p.display_name, m.role, c.scopes, c.expires_at
  FROM public.core_nexus_agent_credentials c
  JOIN public.participants p ON p.id = c.participant_id
  JOIN public.project_memberships m ON m.project_id = c.project_id AND m.participant_id = c.participant_id
  WHERE c.token_hash = p_token_hash
    AND c.revoked_at IS NULL AND c.expires_at > now()
    AND m.revoked_at IS NULL;
$$;

-- Remaining functions to port with the same transform (bodies unchanged
-- apart from the actor parameter; verify each against its migration file
-- before applying):
--   nexus_private.is_project_owner, can_view_participant,
--   has_active_delegation, is_voice_session_member
--   public.ensure_core_nexus_participant, accept_core_nexus_invitation,
--   register_core_nexus_gateway_participant,
--   create_core_nexus_room_invitation, redeem_core_nexus_room_invitation,
--   list_core_nexus_room_join_requests, review_core_nexus_room_join_request,
--   revoke_core_nexus_room_invitation, revoke_core_nexus_agent_credential,
--   issue_core_nexus_agent_credential, redeem_core_nexus_agent_invitation,
--   list_core_nexus_agent_messages, post_core_nexus_agent_message,
--   list_core_nexus_project_agent_grants,
--   create_core_nexus_agent_task, claim_core_nexus_agent_task,
--   complete_core_nexus_agent_task, fail_core_nexus_agent_task,
--   cancel_core_nexus_agent_task,
--   save_core_nexus_agent_task_checkpoint,
--   get_core_nexus_agent_task_checkpoint,
--   list_core_nexus_project_agent_task_checkpoints,
--   revoke_core_nexus_delegation
--
-- The 32 RLS policies are NOT ported. Their predicates become API-layer
-- checks in server/src/db.ts (isProjectMember / isProjectOwner) applied to
-- the direct table queries in server/src/api.ts (projects, messages,
-- project_memberships, delegations, agent_tasks, voice_sessions,
-- voice_consents, project_invitations). The RPCs already enforce
-- membership internally, so the policies were defense-in-depth for those
-- paths; the direct queries are the ones that must gain explicit checks.
