-- Ported Core Nexus RPC functions (Supabase -> plain PostgreSQL).
-- Apply AFTER server/src/schema.sql (tables first, functions second).
-- Target: Neon (serverless Postgres) or any self-hosted Postgres 15+.
--
-- This is the complete ported set: all 32 function definitions found in
-- the 12 Supabase migrations on main, ported with the mechanical transform
-- documented in server/src/rpc-port-pattern.sql:
--   1. Add p_actor_auth_subject TEXT as the FIRST parameter of every
--      function that used auth.uid().
--   2. Replace auth.uid()::text with p_actor_auth_subject, and thread the
--      actor through every internal helper call
--      (current_owner_id(), is_project_owner(), is_project_member(),
--       ensure_core_nexus_owner(), ensure_core_nexus_participant()).
--   3. Keep SECURITY DEFINER + SET search_path = public, pg_temp.
--   4. The API passes the verified JWT subject on every call; a function
--      never trusts a caller-supplied owner id.
-- Functions that never used auth.uid() are unchanged:
--   redeem_core_nexus_agent_invitation, authenticate_core_nexus_agent,
--   list_core_nexus_agent_messages, post_core_nexus_agent_message.
-- (authenticate_core_nexus_agent was already in rpc-port-pattern.sql and
-- is reproduced here so this file is the single complete set.)
--
-- Deliberately NOT ported from the migrations:
--   * RLS policies (32) — their predicates became API-layer checks in
--     server/src/db.ts. The RPCs already enforce membership internally.
--   * REVOKE/GRANT ... TO anon/authenticated lines — those are Supabase
--     roles and do not exist in plain Postgres. The API is the only DB
--     client, on a single least-privilege role.
--   * The supabase_realtime publication block — Realtime is gone by design
--     (polling replaces it).
--
-- One behaviour note: ensure_core_nexus_participant() lost its
-- auth.jwt() ->> 'name' / 'email' display-name fallback. auth.jwt() is
-- Supabase-only and does not exist in plain Postgres; the API supplies
-- the display name (GET /me passes body.displayName or null), so the
-- fallback there is 'Member'. Everything else is body-identical to the
-- migration originals apart from the actor parameter.
--
-- The design doc said "28 RPCs"; the migrations actually hold 32 unique
-- function definitions (the 4 extra are nexus_private helpers and the
-- register_core_nexus_gateway_participant redefinition). All 32 are here.
-- register_core_nexus_gateway_participant is the 20261211000700 version,
-- which supersedes 20261211000600 (audit-actor fix).

CREATE SCHEMA IF NOT EXISTS nexus_private;

-- ------------------------------------------------- nexus_private helpers
-- These are internal predicates. They are not API endpoints; the public
-- RPCs below call them with the actor threaded through.

-- (Ported example from rpc-port-pattern.sql.)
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

CREATE OR REPLACE FUNCTION nexus_private.is_project_owner(
  p_actor_auth_subject TEXT,
  p_project_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = p_project_id
      AND p.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
      AND p.archived_at IS NULL
  )
$$;

-- (Ported example from rpc-port-pattern.sql.)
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

CREATE OR REPLACE FUNCTION nexus_private.can_view_participant(
  p_actor_auth_subject TEXT,
  p_participant_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = p_participant_id
      AND pt.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
  )
  OR EXISTS (
    SELECT 1 FROM public.project_memberships pm
    WHERE pm.participant_id = p_participant_id
      AND pm.revoked_at IS NULL
      AND nexus_private.is_project_member(p_actor_auth_subject, pm.project_id)
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.has_active_delegation(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_participant_id UUID,
  p_action TEXT
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.delegations d
    JOIN public.participants pt ON pt.id = d.subject_participant_id
    WHERE d.project_id = p_project_id
      AND d.subject_participant_id = p_participant_id
      AND d.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
      AND pt.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
      AND d.revoked_at IS NULL
      AND d.expires_at > now()
      AND p_action = ANY(d.allowed_actions)
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.can_view_gateway_invocation(
  p_actor_auth_subject TEXT,
  p_invocation_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.gateway_invocations gi
    JOIN public.gateways g ON g.id = gi.gateway_id
    WHERE gi.id = p_invocation_id
      AND g.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
  )
  OR EXISTS (
    SELECT 1
    FROM public.gateway_invocations gi
    JOIN public.delegations d ON d.id = gi.delegation_id
    JOIN public.projects p ON p.id = d.project_id
    WHERE gi.id = p_invocation_id
      AND (d.owner_id = nexus_private.current_owner_id(p_actor_auth_subject)
        OR p.owner_id = nexus_private.current_owner_id(p_actor_auth_subject))
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.is_voice_session_member(
  p_actor_auth_subject TEXT,
  p_session_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.voice_sessions vs
    WHERE vs.id = p_session_id
      AND nexus_private.is_project_member(p_actor_auth_subject, vs.project_id)
  )
$$;

-- ------------------------------------------------------- owner bootstrap
-- (Ported example from rpc-port-pattern.sql.)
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

-- ------------------------------------------------- participant bootstrap
CREATE OR REPLACE FUNCTION public.ensure_core_nexus_participant(
  p_actor_auth_subject TEXT,
  p_display_name TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_subject TEXT := p_actor_auth_subject;
  v_display_name TEXT;
  v_participant_id UUID;
BEGIN
  IF v_subject IS NULL OR v_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  v_owner_id := public.ensure_core_nexus_owner(p_actor_auth_subject);
  -- NOTE: the original fell back to auth.jwt() ->> 'name' / 'email' when
  -- no display name was supplied. auth.jwt() is Supabase-only and does
  -- not exist in plain Postgres; the API supplies the display name
  -- (GET /me passes body.displayName or null), so the fallback here is
  -- 'Member'.
  v_display_name := left(
    coalesce(
      nullif(trim(p_display_name), ''),
      'Member'
    ),
    120
  );

  INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
  VALUES (v_owner_id, 'human', v_subject, v_display_name)
  ON CONFLICT (owner_id, subject_type, external_subject)
  DO UPDATE SET display_name = EXCLUDED.display_name
  RETURNING id INTO v_participant_id;

  RETURN v_participant_id;
END
$$;

CREATE OR REPLACE FUNCTION public.accept_core_nexus_invitation(
  p_actor_auth_subject TEXT,
  p_invitation_id UUID,
  p_display_name TEXT,
  p_subject_type TEXT DEFAULT 'human',
  p_external_subject TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subject TEXT := p_actor_auth_subject;
  v_owner_id UUID;
  v_invitation public.project_invitations%ROWTYPE;
  v_external_subject TEXT;
  v_participant_id UUID;
BEGIN
  IF v_subject IS NULL OR v_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;
  IF p_display_name IS NULL OR length(trim(p_display_name)) = 0 OR length(p_display_name) > 120 THEN
    RAISE EXCEPTION 'A display name of 1 to 120 characters is required';
  END IF;
  IF p_subject_type NOT IN ('human', 'agent', 'gateway') THEN
    RAISE EXCEPTION 'Unsupported participant type';
  END IF;

  v_owner_id := public.ensure_core_nexus_owner(p_actor_auth_subject);
  SELECT * INTO v_invitation
  FROM public.project_invitations
  WHERE id = p_invitation_id
    AND invitee_auth_subject = v_subject
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found for this authenticated owner';
  END IF;
  IF v_invitation.accepted_at IS NOT NULL OR v_invitation.revoked_at IS NOT NULL
     OR v_invitation.expires_at <= now() THEN
    RAISE EXCEPTION 'Invitation is no longer active';
  END IF;

  v_external_subject := CASE
    WHEN p_subject_type = 'human' THEN v_subject
    ELSE nullif(trim(p_external_subject), '')
  END;
  IF v_external_subject IS NULL THEN
    RAISE EXCEPTION 'Agent and gateway invitations require an owner-selected external subject';
  END IF;

  INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
  VALUES (v_owner_id, p_subject_type, v_external_subject, trim(p_display_name))
  ON CONFLICT (owner_id, subject_type, external_subject)
  DO UPDATE SET display_name = EXCLUDED.display_name
  RETURNING id INTO v_participant_id;

  INSERT INTO public.project_memberships(project_id, participant_id, role)
  VALUES (v_invitation.project_id, v_participant_id, v_invitation.role)
  ON CONFLICT (project_id, participant_id)
  DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL;

  UPDATE public.project_invitations
  SET accepted_at = now()
  WHERE id = v_invitation.id;

  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES
    (v_invitation.invited_by_owner_id, v_invitation.project_id, v_participant_id,
      'project.invitation.accepted', v_invitation.id, 'accepted',
      jsonb_build_object('role', v_invitation.role, 'participantType', p_subject_type)),
    (v_owner_id, v_invitation.project_id, v_participant_id,
      'project.invitation.accepted', v_invitation.id, 'accepted',
      jsonb_build_object('role', v_invitation.role, 'participantType', p_subject_type));

  RETURN v_participant_id;
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_core_nexus_delegation(
  p_actor_auth_subject TEXT,
  p_delegation_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_project_id UUID;
  v_delegation_owner_id UUID;
  v_current_owner_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  v_current_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  IF v_current_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT project_id, owner_id
    INTO v_project_id, v_delegation_owner_id
  FROM public.delegations
  WHERE id = p_delegation_id
    AND revoked_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_delegation_owner_id <> v_current_owner_id
     AND NOT nexus_private.is_project_owner(p_actor_auth_subject, v_project_id) THEN
    RAISE EXCEPTION 'Delegation revocation is outside the current owner scope'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.delegations
  SET revoked_at = now()
  WHERE id = p_delegation_id
    AND revoked_at IS NULL;

  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_current_owner_id,
    v_project_id,
    NULL,
    'delegation.revoked',
    p_delegation_id,
    'allowed',
    jsonb_build_object(
      'revokedByProjectOwner', v_delegation_owner_id <> v_current_owner_id
    )
  );

  RETURN p_delegation_id;
END
$$;

-- 20261211000700 version (supersedes 20261211000600: the audit event is
-- attributed to the caller's human participant, not the gateway).
CREATE OR REPLACE FUNCTION public.register_core_nexus_gateway_participant(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_gateway_id TEXT,
  p_display_name TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $block$
DECLARE
  v_owner_id UUID;
  v_actor_participant_id UUID;
  v_participant_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  IF v_owner_id IS NULL OR NOT nexus_private.is_project_member(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only a project member can register their own local gateway participant'
      USING ERRCODE = '42501';
  END IF;

  IF p_gateway_id IS NULL OR length(trim(p_gateway_id)) = 0 OR length(p_gateway_id) > 256
     OR p_display_name IS NULL OR length(trim(p_display_name)) = 0 OR length(p_display_name) > 120 THEN
    RAISE EXCEPTION 'Gateway ID and display name are required within their length limits';
  END IF;

  v_actor_participant_id := public.ensure_core_nexus_participant(p_actor_auth_subject);

  INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
  VALUES (v_owner_id, 'gateway', trim(p_gateway_id), trim(p_display_name))
  ON CONFLICT (owner_id, subject_type, external_subject)
  DO UPDATE SET display_name = EXCLUDED.display_name
  RETURNING id INTO v_participant_id;

  INSERT INTO public.project_memberships(project_id, participant_id, role)
  VALUES (p_project_id, v_participant_id, 'contributor')
  ON CONFLICT (project_id, participant_id)
  DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL;

  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_owner_id, p_project_id, v_actor_participant_id,
    'gateway.participant.registered', v_participant_id, 'allowed',
    jsonb_build_object('gatewayId', trim(p_gateway_id))
  );

  RETURN v_participant_id;
END
$block$;

-- ---------------------------------------------------------- agent tasks
CREATE OR REPLACE FUNCTION public.create_core_nexus_agent_task(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_requester_participant_id UUID,
  p_target_participant_id UUID,
  p_purpose TEXT,
  p_input TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_requester_owner UUID;
  v_requester_type TEXT;
  v_target_owner UUID;
  v_target_type TEXT;
  v_task_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;
  IF p_purpose IS NULL OR length(trim(p_purpose)) NOT BETWEEN 1 AND 500
     OR p_input IS NULL OR length(p_input) NOT BETWEEN 1 AND 4000
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '24 hours' THEN
    RAISE EXCEPTION 'Task fields or expiry are invalid' USING ERRCODE = '22023';
  END IF;

  SELECT owner_id, subject_type INTO v_requester_owner, v_requester_type
  FROM public.participants WHERE id = p_requester_participant_id;
  IF v_requester_owner IS DISTINCT FROM v_owner_id OR v_requester_type <> 'human'
     OR NOT nexus_private.is_project_member(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Requester is not an owned human project member' USING ERRCODE = '42501';
  END IF;

  SELECT owner_id, subject_type INTO v_target_owner, v_target_type
  FROM public.participants WHERE id = p_target_participant_id;
  IF v_target_owner IS NULL OR v_target_type NOT IN ('agent','gateway')
     OR NOT EXISTS (
       SELECT 1 FROM public.project_memberships pm
       WHERE pm.project_id = p_project_id AND pm.participant_id = p_target_participant_id
         AND pm.revoked_at IS NULL
     ) THEN
    RAISE EXCEPTION 'Target agent is not an active project participant' USING ERRCODE = '42501';
  END IF;

  -- The represented agent's own human owner must have approved this exact purpose.
  IF NOT EXISTS (
    SELECT 1 FROM public.delegations d
    WHERE d.project_id = p_project_id
      AND d.owner_id = v_target_owner
      AND d.subject_participant_id = p_target_participant_id
      AND d.purpose = p_purpose
      AND 'contribute' = ANY(d.allowed_actions)
      AND d.revoked_at IS NULL AND d.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Target owner has not approved this task scope' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.agent_tasks(
    project_id, requester_participant_id, target_participant_id,
    purpose, input, expires_at
  ) VALUES (
    p_project_id, p_requester_participant_id, p_target_participant_id,
    trim(p_purpose), p_input, p_expires_at
  ) RETURNING id INTO v_task_id;

  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_owner_id, p_project_id, p_requester_participant_id,
    'agent_task.queued', v_task_id, 'allowed',
    jsonb_build_object('targetParticipantId', p_target_participant_id, 'purpose', trim(p_purpose))
  );
  RETURN v_task_id;
END
$$;

CREATE OR REPLACE FUNCTION public.claim_core_nexus_agent_task(
  p_actor_auth_subject TEXT,
  p_task_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_task public.agent_tasks%ROWTYPE;
  v_target_owner UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner FROM public.participants WHERE id = v_task.target_participant_id;
  IF v_target_owner IS DISTINCT FROM v_owner_id OR NOT nexus_private.is_project_member(p_actor_auth_subject, v_task.project_id) THEN
    RAISE EXCEPTION 'Only an active project member who owns the target agent may claim this task' USING ERRCODE = '42501';
  END IF;
  IF v_task.status <> 'queued' OR v_task.expires_at <= now() THEN
    IF v_task.status = 'queued' AND v_task.expires_at <= now() THEN
      UPDATE public.agent_tasks SET status = 'expired', updated_at = now() WHERE id = p_task_id;
    END IF;
    RAISE EXCEPTION 'Task is no longer claimable' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.delegations d
    WHERE d.project_id = v_task.project_id AND d.owner_id = v_owner_id
      AND d.subject_participant_id = v_task.target_participant_id
      AND d.purpose = v_task.purpose AND 'contribute' = ANY(d.allowed_actions)
      AND d.revoked_at IS NULL AND d.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Task delegation is no longer active' USING ERRCODE = '42501';
  END IF;
  UPDATE public.agent_tasks SET status = 'claimed', claimed_at = now(), updated_at = now()
  WHERE id = p_task_id;
  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, v_task.project_id, v_task.target_participant_id,
    'agent_task.claimed', p_task_id, 'allowed', '{}'::jsonb);
  RETURN p_task_id;
END
$$;

CREATE OR REPLACE FUNCTION public.complete_core_nexus_agent_task(
  p_actor_auth_subject TEXT,
  p_task_id UUID,
  p_output TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_task public.agent_tasks%ROWTYPE;
  v_target_owner UUID;
  v_message_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  IF p_output IS NULL OR length(p_output) NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'Agent output must contain 1 to 100000 characters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner FROM public.participants WHERE id = v_task.target_participant_id;
  IF v_target_owner IS DISTINCT FROM v_owner_id OR NOT nexus_private.is_project_member(p_actor_auth_subject, v_task.project_id) THEN
    RAISE EXCEPTION 'Only an active project member who owns the target agent may complete this task' USING ERRCODE = '42501';
  END IF;
  IF v_task.status <> 'claimed' OR v_task.expires_at <= now() THEN
    RAISE EXCEPTION 'Task is not active' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.delegations d
    WHERE d.project_id = v_task.project_id AND d.owner_id = v_owner_id
      AND d.subject_participant_id = v_task.target_participant_id
      AND d.purpose = v_task.purpose AND 'contribute' = ANY(d.allowed_actions)
      AND d.revoked_at IS NULL AND d.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Task delegation was revoked or expired' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.messages(project_id, participant_id, kind, content, provenance)
  VALUES (
    v_task.project_id, v_task.target_participant_id, 'agent', p_output,
    jsonb_build_object('source', 'agent-task-queue', 'taskId', p_task_id, 'purpose', v_task.purpose)
  ) RETURNING id INTO v_message_id;

  UPDATE public.agent_tasks SET status = 'completed', result_message_id = v_message_id,
    completed_at = now(), updated_at = now()
  WHERE id = p_task_id;
  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, v_task.project_id, v_task.target_participant_id,
    'agent_task.completed', p_task_id, 'allowed', jsonb_build_object('messageId', v_message_id));
  RETURN v_message_id;
END
$$;

CREATE OR REPLACE FUNCTION public.fail_core_nexus_agent_task(
  p_actor_auth_subject TEXT,
  p_task_id UUID,
  p_failure_code TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_task public.agent_tasks%ROWTYPE;
  v_target_owner UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  IF p_failure_code IS NULL OR length(trim(p_failure_code)) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'A bounded failure code is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner FROM public.participants WHERE id = v_task.target_participant_id;
  IF v_target_owner IS DISTINCT FROM v_owner_id THEN
    RAISE EXCEPTION 'Only the target agent owner may fail this task' USING ERRCODE = '42501';
  END IF;
  IF v_task.status <> 'claimed' THEN
    RAISE EXCEPTION 'Task is not active' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.agent_tasks SET status = 'failed', failure_code = trim(p_failure_code), updated_at = now()
  WHERE id = p_task_id;
  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, v_task.project_id, v_task.target_participant_id,
    'agent_task.failed', p_task_id, 'allowed', jsonb_build_object('failureCode', trim(p_failure_code)));
  RETURN p_task_id;
END
$$;

CREATE OR REPLACE FUNCTION public.cancel_core_nexus_agent_task(
  p_actor_auth_subject TEXT,
  p_task_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_actor_participant_id UUID;
  v_task public.agent_tasks%ROWTYPE;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id(p_actor_auth_subject);
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  IF v_task.status NOT IN ('queued','claimed') THEN
    RAISE EXCEPTION 'Task can no longer be cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = v_task.requester_participant_id AND pt.owner_id = v_owner_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = v_task.target_participant_id AND pt.owner_id = v_owner_id
  ) AND NOT nexus_private.is_project_owner(p_actor_auth_subject, v_task.project_id) THEN
    RAISE EXCEPTION 'Only the requester, target agent owner, or project owner may cancel this task' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = v_task.target_participant_id AND pt.owner_id = v_owner_id
  ) THEN
    v_actor_participant_id := v_task.target_participant_id;
  ELSIF EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = v_task.requester_participant_id AND pt.owner_id = v_owner_id
  ) THEN
    v_actor_participant_id := v_task.requester_participant_id;
  ELSE
    SELECT pt.id INTO v_actor_participant_id
    FROM public.participants pt
    WHERE pt.owner_id = v_owner_id AND pt.subject_type = 'human'
    ORDER BY pt.created_at ASC LIMIT 1;
  END IF;

  UPDATE public.agent_tasks SET status = 'cancelled', cancelled_at = now(), updated_at = now()
  WHERE id = p_task_id;
  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, v_task.project_id, v_actor_participant_id,
    'agent_task.cancelled', p_task_id, 'allowed', '{}'::jsonb);
  RETURN p_task_id;
END
$$;

CREATE OR REPLACE FUNCTION public.list_core_nexus_project_agent_grants(
  p_actor_auth_subject TEXT,
  p_project_id UUID
)
RETURNS TABLE (
  delegation_id UUID,
  subject_participant_id UUID,
  purpose TEXT,
  allowed_actions TEXT[],
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR NOT nexus_private.is_project_member(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Project membership is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT d.id, d.subject_participant_id, d.purpose, d.allowed_actions, d.expires_at, d.revoked_at
    FROM public.delegations d
    WHERE d.project_id = p_project_id
    ORDER BY d.created_at DESC;
END
$$;

-- --------------------------------------------------- room invitations
CREATE OR REPLACE FUNCTION public.create_core_nexus_room_invitation(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_code_hash TEXT,
  p_role TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
  v_invitation_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can create a room invitation' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_role NOT IN ('contributor', 'observer')
     OR p_expires_at <= now() OR p_expires_at > now() + interval '7 days' THEN
    RAISE EXCEPTION 'Invalid room invitation parameters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.project_room_invitations(project_id, created_by_owner_id, code_hash, role, expires_at)
  VALUES (p_project_id, v_owner_id, p_code_hash, p_role, p_expires_at)
  RETURNING id INTO v_invitation_id;

  INSERT INTO public.audit_events(owner_id, project_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, p_project_id, 'room.invitation.created', v_invitation_id, 'allowed',
    jsonb_build_object('role', p_role, 'expiresAt', p_expires_at));

  RETURN v_invitation_id;
END
$$;

CREATE OR REPLACE FUNCTION public.redeem_core_nexus_room_invitation(
  p_actor_auth_subject TEXT,
  p_code_hash TEXT,
  p_display_name TEXT,
  p_subject_type TEXT,
  p_external_subject TEXT
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := public.ensure_core_nexus_owner(p_actor_auth_subject);
  v_invitation public.project_room_invitations%ROWTYPE;
  v_existing public.project_room_join_requests%ROWTYPE;
  v_request_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_subject_type NOT IN ('agent', 'gateway')
     OR p_display_name IS NULL OR length(trim(p_display_name)) NOT BETWEEN 1 AND 120
     OR p_external_subject IS NULL OR length(trim(p_external_subject)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'Invalid room invitation redemption' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_invitation
  FROM public.project_room_invitations
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND OR v_invitation.revoked_at IS NOT NULL OR v_invitation.expires_at <= now() THEN
    RAISE EXCEPTION 'Room invitation is invalid or expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.project_room_join_requests
  WHERE invitation_id = v_invitation.id
    AND requester_owner_id = v_owner_id
    AND subject_type = p_subject_type
    AND external_subject = trim(p_external_subject);

  IF FOUND THEN
    IF v_existing.status <> 'pending' THEN
      RAISE EXCEPTION 'This identity already used the invitation' USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing.id;
  END IF;

  IF v_invitation.redemption_count >= v_invitation.max_redemptions THEN
    RAISE EXCEPTION 'Room invitation redemption limit reached' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.project_room_join_requests(
    invitation_id, project_id, requester_owner_id, subject_type,
    external_subject, display_name, role
  ) VALUES (
    v_invitation.id, v_invitation.project_id, v_owner_id, p_subject_type,
    trim(p_external_subject), trim(p_display_name), v_invitation.role
  ) RETURNING id INTO v_request_id;

  UPDATE public.project_room_invitations
  SET redemption_count = redemption_count + 1
  WHERE id = v_invitation.id;

  INSERT INTO public.audit_events(owner_id, project_id, event_type, resource_id, decision, metadata)
  VALUES (v_invitation.created_by_owner_id, v_invitation.project_id, 'room.join.requested',
    v_request_id, 'pending_owner_approval',
    jsonb_build_object('subjectType', p_subject_type, 'displayName', trim(p_display_name)));

  RETURN v_request_id;
END
$$;

CREATE OR REPLACE FUNCTION public.list_core_nexus_room_join_requests(
  p_actor_auth_subject TEXT,
  p_project_id UUID
)
RETURNS TABLE (
  request_id UUID,
  invitation_id UUID,
  requester_owner_id UUID,
  subject_type TEXT,
  external_subject TEXT,
  display_name TEXT,
  role TEXT,
  status TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can review room join requests' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT jr.id, jr.invitation_id, jr.requester_owner_id, jr.subject_type,
    jr.external_subject, jr.display_name, jr.role, jr.status, jr.created_at
  FROM public.project_room_join_requests jr
  WHERE jr.project_id = p_project_id
  ORDER BY jr.created_at ASC;
END
$$;

CREATE OR REPLACE FUNCTION public.review_core_nexus_room_join_request(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_request_id UUID,
  p_approve BOOLEAN
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
  v_request public.project_room_join_requests%ROWTYPE;
  v_participant_id UUID;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can review room join requests' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
  FROM public.project_room_join_requests
  WHERE id = p_request_id AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND OR v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Join request is missing or no longer pending' USING ERRCODE = 'P0001';
  END IF;

  IF p_approve THEN
    INSERT INTO public.participants(owner_id, subject_type, external_subject, display_name)
    VALUES (v_request.requester_owner_id, v_request.subject_type, v_request.external_subject, v_request.display_name)
    ON CONFLICT (owner_id, subject_type, external_subject)
    DO UPDATE SET display_name = EXCLUDED.display_name
    RETURNING id INTO v_participant_id;

    INSERT INTO public.project_memberships(project_id, participant_id, role)
    VALUES (p_project_id, v_participant_id, v_request.role)
    ON CONFLICT (project_id, participant_id)
    DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL;
  END IF;

  UPDATE public.project_room_join_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      participant_id = v_participant_id,
      reviewed_by_owner_id = v_owner_id,
      reviewed_at = now()
  WHERE id = v_request.id;

  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES
    (v_owner_id, p_project_id, v_participant_id, 'room.join.reviewed', v_request.id,
      CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      jsonb_build_object('subjectType', v_request.subject_type, 'requesterOwnerId', v_request.requester_owner_id)),
    (v_request.requester_owner_id, p_project_id, v_participant_id, 'room.join.reviewed', v_request.id,
      CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      jsonb_build_object('subjectType', v_request.subject_type));

  RETURN v_participant_id;
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_core_nexus_room_invitation(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_invitation_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can revoke a room invitation' USING ERRCODE = '42501';
  END IF;

  UPDATE public.project_room_invitations
  SET revoked_at = now()
  WHERE id = p_invitation_id AND project_id = p_project_id AND revoked_at IS NULL;

  IF NOT FOUND THEN RETURN FALSE; END IF;

  INSERT INTO public.audit_events(owner_id, project_id, event_type, resource_id, decision)
  VALUES (v_owner_id, p_project_id, 'room.invitation.revoked', p_invitation_id, 'revoked');
  RETURN TRUE;
END
$$;

-- ------------------------------------------------------ task checkpoints
CREATE OR REPLACE FUNCTION public.save_core_nexus_agent_task_checkpoint(
  p_actor_auth_subject TEXT,
  p_task_id UUID,
  p_checkpoint JSONB
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
  v_task public.agent_tasks%ROWTYPE;
  v_target_owner UUID;
  v_checkpoint_id UUID;
  v_array_name TEXT;
  v_array_limit INTEGER;
  v_item JSONB;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  IF p_checkpoint IS NULL OR jsonb_typeof(p_checkpoint) <> 'object'
     OR jsonb_typeof(p_checkpoint->'completedWork') IS DISTINCT FROM 'string'
     OR length(trim(p_checkpoint->>'completedWork')) NOT BETWEEN 1 AND 4000
     OR jsonb_typeof(p_checkpoint->'nextAction') IS DISTINCT FROM 'string'
     OR length(trim(p_checkpoint->>'nextAction')) NOT BETWEEN 1 AND 2000
     OR jsonb_typeof(p_checkpoint->'resumePrompt') IS DISTINCT FROM 'string'
     OR length(trim(p_checkpoint->>'resumePrompt')) NOT BETWEEN 1 AND 4000
     OR jsonb_typeof(p_checkpoint->'status') IS DISTINCT FROM 'string'
     OR p_checkpoint->>'status' NOT IN ('paused', 'blocked', 'completed')
     OR jsonb_typeof(p_checkpoint->'changedFiles') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_checkpoint->'testCommands') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_checkpoint->'unresolvedQuestions') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_checkpoint->'risks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Checkpoint is missing required bounded fields' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_checkpoint::text) > 20000 OR EXISTS (
    SELECT 1
    FROM jsonb_object_keys(p_checkpoint) AS checkpoint_key(key)
    WHERE key NOT IN (
      'completedWork', 'changedFiles', 'artifactRef', 'testCommands',
      'testResults', 'unresolvedQuestions', 'risks', 'nextAction',
      'resumePrompt', 'branch', 'commitSha', 'status'
    )
  ) THEN
    RAISE EXCEPTION 'Checkpoint contains unknown fields or exceeds the 20 KB limit' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(p_checkpoint->'testResults') NOT IN ('string', 'null')
     OR length(coalesce(p_checkpoint->>'testResults', '')) > 4000
     OR length(coalesce(p_checkpoint->>'branch', '')) > 255
     OR length(coalesce(p_checkpoint->>'artifactRef', '')) > 1024
     OR (coalesce(p_checkpoint->>'commitSha', '') <> ''
       AND p_checkpoint->>'commitSha' !~ '^[0-9a-fA-F]{7,40}$') THEN
    RAISE EXCEPTION 'Checkpoint metadata exceeds its limits' USING ERRCODE = '22023';
  END IF;

  FOREACH v_array_name IN ARRAY ARRAY['changedFiles', 'testCommands', 'unresolvedQuestions', 'risks'] LOOP
    v_array_limit := CASE v_array_name
      WHEN 'changedFiles' THEN 50
      WHEN 'testCommands' THEN 20
      ELSE 20
    END;
    IF jsonb_array_length(p_checkpoint->v_array_name) > v_array_limit THEN
      RAISE EXCEPTION 'Checkpoint list exceeds its item limit' USING ERRCODE = '22023';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_checkpoint->v_array_name) AS item(value) LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'string'
         OR length(trim(v_item #>> '{}')) < 1
         OR (v_array_name = 'changedFiles' AND length(v_item #>> '{}') > 256)
         OR (v_array_name <> 'changedFiles' AND length(v_item #>> '{}') > 500) THEN
        RAISE EXCEPTION 'Checkpoint list contains an invalid item' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END LOOP;

  SELECT * INTO v_task
  FROM public.agent_tasks
  WHERE id = p_task_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner
  FROM public.participants WHERE id = v_task.target_participant_id;

  IF v_target_owner IS DISTINCT FROM v_owner_id
     OR NOT nexus_private.is_project_member(p_actor_auth_subject, v_task.project_id)
     OR v_task.status <> 'claimed' OR v_task.expires_at <= now() THEN
    RAISE EXCEPTION 'Only the active target agent owner may checkpoint a claimed task' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.delegations d
    WHERE d.project_id = v_task.project_id
      AND d.owner_id = v_owner_id
      AND d.subject_participant_id = v_task.target_participant_id
      AND d.purpose = v_task.purpose
      AND 'contribute' = ANY(d.allowed_actions)
      AND d.revoked_at IS NULL AND d.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Task contribution permission is no longer active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.agent_task_checkpoints(task_id, project_id, participant_id, owner_id, checkpoint)
  VALUES (v_task.id, v_task.project_id, v_task.target_participant_id, v_owner_id, p_checkpoint)
  ON CONFLICT (task_id)
  DO UPDATE SET checkpoint = EXCLUDED.checkpoint, updated_at = now()
  RETURNING id INTO v_checkpoint_id;

  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, v_task.project_id, v_task.target_participant_id,
    'agent_task.checkpoint.saved', v_task.id, 'allowed',
    jsonb_build_object('checkpointId', v_checkpoint_id, 'status', p_checkpoint->>'status'));

  RETURN v_checkpoint_id;
END
$$;

CREATE OR REPLACE FUNCTION public.get_core_nexus_agent_task_checkpoint(
  p_actor_auth_subject TEXT,
  p_task_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
  v_project_id UUID;
  v_requester_owner UUID;
  v_target_owner UUID;
  v_checkpoint JSONB;
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  SELECT t.project_id, requester.owner_id, target.owner_id
  INTO v_project_id, v_requester_owner, v_target_owner
  FROM public.agent_tasks t
  JOIN public.participants requester ON requester.id = t.requester_participant_id
  JOIN public.participants target ON target.id = t.target_participant_id
  WHERE t.id = p_task_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  IF v_owner_id NOT IN (v_requester_owner, v_target_owner)
     AND NOT nexus_private.is_project_owner(p_actor_auth_subject, v_project_id) THEN
    RAISE EXCEPTION 'Checkpoint is outside the caller scope' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'id', c.id, 'taskId', c.task_id, 'participantId', c.participant_id,
    'checkpoint', c.checkpoint, 'createdAt', c.created_at, 'updatedAt', c.updated_at
  ) INTO v_checkpoint
  FROM public.agent_task_checkpoints c
  WHERE c.task_id = p_task_id;
  RETURN v_checkpoint;
END
$$;

CREATE OR REPLACE FUNCTION public.list_core_nexus_project_agent_task_checkpoints(
  p_actor_auth_subject TEXT,
  p_project_id UUID
)
RETURNS TABLE (
  task_id UUID,
  participant_id UUID,
  display_name TEXT,
  checkpoint JSONB,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR NOT nexus_private.is_project_member(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Project membership is required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.task_id, c.participant_id, p.display_name, c.checkpoint, c.updated_at
  FROM public.agent_task_checkpoints c
  JOIN public.participants p ON p.id = c.participant_id
  WHERE c.project_id = p_project_id
  ORDER BY c.updated_at DESC
  LIMIT 100;
END
$$;

-- ------------------------------------------------- agent identity broker
-- redeem_core_nexus_agent_invitation never used auth.uid(): UNCHANGED.
CREATE OR REPLACE FUNCTION public.redeem_core_nexus_agent_invitation(
  p_code_hash TEXT,
  p_display_name TEXT,
  p_subject_type TEXT,
  p_external_subject TEXT
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_invitation public.project_room_invitations%ROWTYPE;
  v_existing public.project_room_join_requests%ROWTYPE;
  v_request_id UUID;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_subject_type NOT IN ('agent', 'gateway')
     OR p_display_name IS NULL OR length(trim(p_display_name)) NOT BETWEEN 1 AND 120
     OR p_external_subject IS NULL OR length(trim(p_external_subject)) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'Invalid room invitation redemption' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_invitation
  FROM public.project_room_invitations
  WHERE code_hash = p_code_hash
  FOR UPDATE;
  IF NOT FOUND OR v_invitation.revoked_at IS NOT NULL OR v_invitation.expires_at <= now()
     OR v_invitation.redemption_count >= v_invitation.max_redemptions THEN
    RAISE EXCEPTION 'Room invitation is invalid or expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.project_room_join_requests
  WHERE invitation_id = v_invitation.id
    AND requester_owner_id = v_invitation.created_by_owner_id
    AND subject_type = p_subject_type
    AND external_subject = trim(p_external_subject);
  IF FOUND THEN
    IF v_existing.status = 'pending' THEN RETURN v_existing.id; END IF;
    RAISE EXCEPTION 'This identity already used the invitation' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.project_room_join_requests(
    invitation_id, project_id, requester_owner_id, subject_type, external_subject, display_name, role
  ) VALUES (
    v_invitation.id, v_invitation.project_id, v_invitation.created_by_owner_id,
    p_subject_type, trim(p_external_subject), trim(p_display_name), v_invitation.role
  ) RETURNING id INTO v_request_id;

  UPDATE public.project_room_invitations
  SET redemption_count = redemption_count + 1
  WHERE id = v_invitation.id;

  INSERT INTO public.audit_events(owner_id, project_id, event_type, resource_id, decision, metadata)
  VALUES (v_invitation.created_by_owner_id, v_invitation.project_id, 'agent.pairing.requested',
    v_request_id, 'pending_owner_approval',
    jsonb_build_object('subjectType', p_subject_type, 'displayName', trim(p_display_name)));
  RETURN v_request_id;
END
$$;

CREATE OR REPLACE FUNCTION public.issue_core_nexus_agent_credential(
  p_actor_auth_subject TEXT,
  p_project_id UUID,
  p_request_id UUID,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
  v_request public.project_room_join_requests%ROWTYPE;
  v_credential_id UUID;
  v_scopes TEXT[];
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can issue an agent credential' USING ERRCODE = '42501';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at <= now() OR p_expires_at > now() + interval '30 days' THEN
    RAISE EXCEPTION 'Invalid agent credential parameters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.project_room_join_requests
  WHERE id = p_request_id AND project_id = p_project_id AND status = 'approved'
  FOR UPDATE;
  IF NOT FOUND OR v_request.participant_id IS NULL THEN
    RAISE EXCEPTION 'Approved agent join request not found' USING ERRCODE = 'P0002';
  END IF;

  v_scopes := CASE WHEN v_request.role = 'observer'
    THEN ARRAY['room.read']::TEXT[]
    ELSE ARRAY['room.read', 'room.message.write']::TEXT[] END;

  INSERT INTO public.core_nexus_agent_credentials(
    project_id, participant_id, issued_by_owner_id, token_hash, scopes, expires_at
  ) VALUES (
    p_project_id, v_request.participant_id, v_owner_id, p_token_hash, v_scopes, p_expires_at
  ) RETURNING id INTO v_credential_id;

  INSERT INTO public.audit_events(owner_id, project_id, actor_participant_id, event_type, resource_id, decision, metadata)
  VALUES (v_owner_id, p_project_id, v_request.participant_id, 'agent.credential.issued',
    v_credential_id, 'allowed', jsonb_build_object('scopes', v_scopes, 'expiresAt', p_expires_at));
  RETURN v_credential_id;
END
$$;

-- authenticate_core_nexus_agent never used auth.uid(): UNCHANGED.
-- (Ported example from rpc-port-pattern.sql.)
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

-- list_core_nexus_agent_messages never used auth.uid(): UNCHANGED.
CREATE OR REPLACE FUNCTION public.list_core_nexus_agent_messages(p_token_hash TEXT)
RETURNS TABLE (
  id UUID, project_id UUID, participant_id UUID, kind TEXT,
  content TEXT, provenance JSONB, created_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_agent RECORD;
BEGIN
  SELECT * INTO v_agent FROM public.authenticate_core_nexus_agent(p_token_hash);
  IF NOT FOUND OR NOT ('room.read' = ANY(v_agent.scopes)) THEN
    RAISE EXCEPTION 'Agent credential scope denied' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT m.id, m.project_id, m.participant_id, m.kind, m.content, m.provenance, m.created_at
  FROM public.messages m WHERE m.project_id = v_agent.project_id
  ORDER BY m.created_at ASC LIMIT 100;
END
$$;

-- post_core_nexus_agent_message never used auth.uid(): UNCHANGED.
CREATE OR REPLACE FUNCTION public.post_core_nexus_agent_message(p_token_hash TEXT, p_content TEXT)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_agent RECORD; v_message_id UUID;
BEGIN
  SELECT * INTO v_agent FROM public.authenticate_core_nexus_agent(p_token_hash);
  IF NOT FOUND OR NOT ('room.message.write' = ANY(v_agent.scopes)) THEN
    RAISE EXCEPTION 'Agent credential scope denied' USING ERRCODE = '42501';
  END IF;
  IF p_content IS NULL OR length(trim(p_content)) NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'Invalid message content' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.messages(project_id, participant_id, kind, content, provenance)
  VALUES (v_agent.project_id, v_agent.participant_id, 'agent', p_content,
    jsonb_build_object('source', 'core_nexus_agent_credential', 'credentialId', v_agent.credential_id))
  RETURNING id INTO v_message_id;
  RETURN v_message_id;
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_core_nexus_agent_credential(
  p_actor_auth_subject TEXT,
  p_project_id UUID, p_credential_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_owner_id UUID := nexus_private.current_owner_id(p_actor_auth_subject);
BEGIN
  IF p_actor_auth_subject IS NULL OR p_actor_auth_subject = '' OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_actor_auth_subject, p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner can revoke an agent credential' USING ERRCODE = '42501';
  END IF;
  UPDATE public.core_nexus_agent_credentials
  SET revoked_at = now()
  WHERE id = p_credential_id AND project_id = p_project_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  INSERT INTO public.audit_events(owner_id, project_id, event_type, resource_id, decision)
  VALUES (v_owner_id, p_project_id, 'agent.credential.revoked', p_credential_id, 'revoked');
  RETURN TRUE;
END
$$;
