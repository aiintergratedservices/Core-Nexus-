-- Supabase/PostgreSQL authorization layer for shared Core Nexus rooms.
-- Apply as a versioned migration. This is not a production deployment command.

CREATE SCHEMA IF NOT EXISTS nexus_private;
REVOKE ALL ON SCHEMA nexus_private FROM PUBLIC;
GRANT USAGE ON SCHEMA nexus_private TO authenticated;

CREATE TABLE IF NOT EXISTS public.project_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  invited_by_owner_id UUID NOT NULL REFERENCES public.owners(id),
  invitee_auth_subject TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (invitee_auth_subject <> ''),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_invitations_pending_unique
  ON public.project_invitations(project_id, invitee_auth_subject)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE OR REPLACE FUNCTION nexus_private.current_owner_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT o.id
  FROM public.owners AS o
  WHERE o.auth_subject = auth.uid()::text
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.ensure_core_nexus_owner()
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subject TEXT := auth.uid()::text;
  v_owner_id UUID;
BEGIN
  IF v_subject IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;
  INSERT INTO public.owners(auth_subject)
  VALUES (v_subject)
  ON CONFLICT (auth_subject) DO UPDATE SET auth_subject = EXCLUDED.auth_subject
  RETURNING id INTO v_owner_id;
  RETURN v_owner_id;
END
$$;

CREATE OR REPLACE FUNCTION nexus_private.is_project_owner(p_project_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = p_project_id
      AND p.owner_id = nexus_private.current_owner_id()
      AND p.archived_at IS NULL
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.is_project_member(p_project_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    nexus_private.is_project_owner(p_project_id)
    OR EXISTS (
      SELECT 1
      FROM public.project_memberships pm
      JOIN public.participants pt ON pt.id = pm.participant_id
      WHERE pm.project_id = p_project_id
        AND pt.owner_id = nexus_private.current_owner_id()
        AND pm.revoked_at IS NULL
    )
$$;

CREATE OR REPLACE FUNCTION nexus_private.can_view_participant(p_participant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.participants pt
    WHERE pt.id = p_participant_id
      AND pt.owner_id = nexus_private.current_owner_id()
  )
  OR EXISTS (
    SELECT 1 FROM public.project_memberships pm
    WHERE pm.participant_id = p_participant_id
      AND pm.revoked_at IS NULL
      AND nexus_private.is_project_member(pm.project_id)
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.has_active_delegation(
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
      AND d.owner_id = nexus_private.current_owner_id()
      AND pt.owner_id = nexus_private.current_owner_id()
      AND d.revoked_at IS NULL
      AND d.expires_at > now()
      AND p_action = ANY(d.allowed_actions)
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.can_view_gateway_invocation(p_invocation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.gateway_invocations gi
    JOIN public.gateways g ON g.id = gi.gateway_id
    WHERE gi.id = p_invocation_id
      AND g.owner_id = nexus_private.current_owner_id()
  )
  OR EXISTS (
    SELECT 1
    FROM public.gateway_invocations gi
    JOIN public.delegations d ON d.id = gi.delegation_id
    JOIN public.projects p ON p.id = d.project_id
    WHERE gi.id = p_invocation_id
      AND (d.owner_id = nexus_private.current_owner_id()
        OR p.owner_id = nexus_private.current_owner_id())
  )
$$;

CREATE OR REPLACE FUNCTION nexus_private.is_voice_session_member(p_session_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.voice_sessions vs
    WHERE vs.id = p_session_id
      AND nexus_private.is_project_member(vs.project_id)
  )
$$;

CREATE OR REPLACE FUNCTION public.accept_core_nexus_invitation(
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
  v_subject TEXT := auth.uid()::text;
  v_owner_id UUID;
  v_invitation public.project_invitations%ROWTYPE;
  v_external_subject TEXT;
  v_participant_id UUID;
BEGIN
  IF v_subject IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;
  IF p_display_name IS NULL OR length(trim(p_display_name)) = 0 OR length(p_display_name) > 120 THEN
    RAISE EXCEPTION 'A display name of 1 to 120 characters is required';
  END IF;
  IF p_subject_type NOT IN ('human', 'agent', 'gateway') THEN
    RAISE EXCEPTION 'Unsupported participant type';
  END IF;

  v_owner_id := public.ensure_core_nexus_owner();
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

ALTER TABLE public.owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gateways ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gateway_invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS owners_select_self ON public.owners;
CREATE POLICY owners_select_self ON public.owners
  FOR SELECT TO authenticated
  USING (auth_subject = auth.uid()::text);
DROP POLICY IF EXISTS owners_insert_self ON public.owners;
CREATE POLICY owners_insert_self ON public.owners
  FOR INSERT TO authenticated
  WITH CHECK (auth_subject = auth.uid()::text);

DROP POLICY IF EXISTS projects_select_member ON public.projects;
CREATE POLICY projects_select_member ON public.projects
  FOR SELECT TO authenticated
  USING (owner_id = nexus_private.current_owner_id()
    OR nexus_private.is_project_member(id));
DROP POLICY IF EXISTS projects_insert_owner ON public.projects;
CREATE POLICY projects_insert_owner ON public.projects
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = nexus_private.current_owner_id());
DROP POLICY IF EXISTS projects_update_owner ON public.projects;
CREATE POLICY projects_update_owner ON public.projects
  FOR UPDATE TO authenticated
  USING (owner_id = nexus_private.current_owner_id())
  WITH CHECK (owner_id = nexus_private.current_owner_id());
DROP POLICY IF EXISTS projects_delete_owner ON public.projects;
CREATE POLICY projects_delete_owner ON public.projects
  FOR DELETE TO authenticated
  USING (owner_id = nexus_private.current_owner_id());

DROP POLICY IF EXISTS participants_select_visible ON public.participants;
CREATE POLICY participants_select_visible ON public.participants
  FOR SELECT TO authenticated
  USING (owner_id = nexus_private.current_owner_id()
    OR nexus_private.can_view_participant(id));
DROP POLICY IF EXISTS participants_insert_self ON public.participants;
CREATE POLICY participants_insert_self ON public.participants
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = nexus_private.current_owner_id());
DROP POLICY IF EXISTS participants_update_self ON public.participants;
CREATE POLICY participants_update_self ON public.participants
  FOR UPDATE TO authenticated
  USING (owner_id = nexus_private.current_owner_id())
  WITH CHECK (owner_id = nexus_private.current_owner_id());

DROP POLICY IF EXISTS memberships_select_project_members ON public.project_memberships;
CREATE POLICY memberships_select_project_members ON public.project_memberships
  FOR SELECT TO authenticated
  USING (nexus_private.is_project_member(project_id)
    OR EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id()));
DROP POLICY IF EXISTS memberships_insert_project_owner ON public.project_memberships;
CREATE POLICY memberships_insert_project_owner ON public.project_memberships
  FOR INSERT TO authenticated
  WITH CHECK (nexus_private.is_project_owner(project_id)
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id()));
DROP POLICY IF EXISTS memberships_update_owner_or_subject ON public.project_memberships;
DROP POLICY IF EXISTS memberships_update_project_owner ON public.project_memberships;
CREATE POLICY memberships_update_project_owner ON public.project_memberships
  FOR UPDATE TO authenticated
  USING (nexus_private.is_project_owner(project_id))
  WITH CHECK (nexus_private.is_project_owner(project_id));
DROP POLICY IF EXISTS memberships_delete_owner_or_subject ON public.project_memberships;
CREATE POLICY memberships_delete_owner_or_subject ON public.project_memberships
  FOR DELETE TO authenticated
  USING (nexus_private.is_project_owner(project_id)
    OR EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id()));

DROP POLICY IF EXISTS invitations_select_inviter_or_invitee ON public.project_invitations;
CREATE POLICY invitations_select_inviter_or_invitee ON public.project_invitations
  FOR SELECT TO authenticated
  USING (invited_by_owner_id = nexus_private.current_owner_id()
    OR invitee_auth_subject = auth.uid()::text);
DROP POLICY IF EXISTS invitations_insert_project_owner ON public.project_invitations;
CREATE POLICY invitations_insert_project_owner ON public.project_invitations
  FOR INSERT TO authenticated
  WITH CHECK (invited_by_owner_id = nexus_private.current_owner_id()
    AND nexus_private.is_project_owner(project_id)
    AND invitee_auth_subject <> auth.uid()::text
    AND expires_at > now());
DROP POLICY IF EXISTS invitations_revoke_project_owner ON public.project_invitations;
CREATE POLICY invitations_revoke_project_owner ON public.project_invitations
  FOR UPDATE TO authenticated
  USING (invited_by_owner_id = nexus_private.current_owner_id()
    AND nexus_private.is_project_owner(project_id))
  WITH CHECK (invited_by_owner_id = nexus_private.current_owner_id()
    AND nexus_private.is_project_owner(project_id));

DROP POLICY IF EXISTS delegations_select_owner_or_project_owner ON public.delegations;
CREATE POLICY delegations_select_owner_or_project_owner ON public.delegations
  FOR SELECT TO authenticated
  USING (owner_id = nexus_private.current_owner_id()
    OR nexus_private.is_project_owner(project_id));
DROP POLICY IF EXISTS delegations_insert_subject_owner ON public.delegations;
CREATE POLICY delegations_insert_subject_owner ON public.delegations
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = nexus_private.current_owner_id()
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = subject_participant_id AND pt.owner_id = nexus_private.current_owner_id())
    AND nexus_private.is_project_member(project_id)
    AND expires_at > now()
    AND allowed_actions <@ ARRAY['read_selected_context','contribute','critique','invoke_provider']::text[]);
DROP POLICY IF EXISTS delegations_update_subject_owner ON public.delegations;
CREATE POLICY delegations_update_subject_owner ON public.delegations
  FOR UPDATE TO authenticated
  USING (owner_id = nexus_private.current_owner_id())
  WITH CHECK (owner_id = nexus_private.current_owner_id()
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = subject_participant_id AND pt.owner_id = nexus_private.current_owner_id())
    AND nexus_private.is_project_member(project_id));

DROP POLICY IF EXISTS messages_select_project_member ON public.messages;
CREATE POLICY messages_select_project_member ON public.messages
  FOR SELECT TO authenticated
  USING (nexus_private.is_project_member(project_id));
DROP POLICY IF EXISTS messages_insert_attributed_member ON public.messages;
CREATE POLICY messages_insert_attributed_member ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    nexus_private.is_project_member(project_id)
    AND EXISTS (
      SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id
        AND pt.owner_id = nexus_private.current_owner_id()
        AND (kind <> 'agent' OR nexus_private.has_active_delegation(project_id, participant_id, 'contribute'))
    )
  );

DROP POLICY IF EXISTS gateways_select_owner ON public.gateways;
CREATE POLICY gateways_select_owner ON public.gateways
  FOR SELECT TO authenticated USING (owner_id = nexus_private.current_owner_id());
DROP POLICY IF EXISTS gateways_insert_owner ON public.gateways;
CREATE POLICY gateways_insert_owner ON public.gateways
  FOR INSERT TO authenticated WITH CHECK (owner_id = nexus_private.current_owner_id());
DROP POLICY IF EXISTS gateways_update_owner ON public.gateways;
CREATE POLICY gateways_update_owner ON public.gateways
  FOR UPDATE TO authenticated
  USING (owner_id = nexus_private.current_owner_id())
  WITH CHECK (owner_id = nexus_private.current_owner_id());

DROP POLICY IF EXISTS gateway_invocations_select_authorized ON public.gateway_invocations;
CREATE POLICY gateway_invocations_select_authorized ON public.gateway_invocations
  FOR SELECT TO authenticated
  USING (nexus_private.can_view_gateway_invocation(id));
DROP POLICY IF EXISTS voice_sessions_select_member ON public.voice_sessions;
CREATE POLICY voice_sessions_select_member ON public.voice_sessions
  FOR SELECT TO authenticated
  USING (nexus_private.is_project_member(project_id));
DROP POLICY IF EXISTS voice_sessions_insert_member ON public.voice_sessions;
CREATE POLICY voice_sessions_insert_member ON public.voice_sessions
  FOR INSERT TO authenticated
  WITH CHECK (created_by = nexus_private.current_owner_id()
    AND nexus_private.is_project_member(project_id));
DROP POLICY IF EXISTS voice_sessions_update_creator ON public.voice_sessions;
CREATE POLICY voice_sessions_update_creator ON public.voice_sessions
  FOR UPDATE TO authenticated
  USING (created_by = nexus_private.current_owner_id()
    AND nexus_private.is_project_member(project_id))
  WITH CHECK (created_by = nexus_private.current_owner_id()
    AND nexus_private.is_project_member(project_id));

DROP POLICY IF EXISTS voice_consents_select_session_member ON public.voice_consents;
CREATE POLICY voice_consents_select_session_member ON public.voice_consents
  FOR SELECT TO authenticated
  USING (nexus_private.is_voice_session_member(session_id));
DROP POLICY IF EXISTS voice_consents_insert_participant_owner ON public.voice_consents;
CREATE POLICY voice_consents_insert_participant_owner ON public.voice_consents
  FOR INSERT TO authenticated
  WITH CHECK (
    nexus_private.is_voice_session_member(session_id)
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id())
  );
DROP POLICY IF EXISTS voice_consents_update_participant_owner ON public.voice_consents;
CREATE POLICY voice_consents_update_participant_owner ON public.voice_consents
  FOR UPDATE TO authenticated
  USING (nexus_private.is_voice_session_member(session_id)
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id()))
  WITH CHECK (nexus_private.is_voice_session_member(session_id)
    AND EXISTS (SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id AND pt.owner_id = nexus_private.current_owner_id()));

DROP POLICY IF EXISTS audit_events_select_owner ON public.audit_events;
CREATE POLICY audit_events_select_owner ON public.audit_events
  FOR SELECT TO authenticated USING (owner_id = nexus_private.current_owner_id());
GRANT EXECUTE ON FUNCTION nexus_private.current_owner_id() TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.is_project_owner(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.is_project_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.can_view_participant(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.has_active_delegation(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.can_view_gateway_invocation(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION nexus_private.is_voice_session_member(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.ensure_core_nexus_owner() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accept_core_nexus_invitation(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_core_nexus_owner() TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_core_nexus_invitation(UUID, TEXT, TEXT, TEXT) TO authenticated;

GRANT SELECT, INSERT ON public.owners TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.participants TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.project_memberships TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.project_invitations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.delegations TO authenticated;
GRANT SELECT, INSERT ON public.messages TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.gateways TO authenticated;
GRANT SELECT ON public.gateway_invocations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.voice_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.voice_consents TO authenticated;
GRANT SELECT ON public.audit_events TO authenticated;
