-- Core Nexus-owned agent identities and short-lived credentials.
-- Agents redeem a room invitation without creating a Supabase Auth account.
-- All privileged operations remain narrow SECURITY DEFINER RPCs; no service-role key is used.

CREATE TABLE IF NOT EXISTS public.core_nexus_agent_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  issued_by_owner_id UUID NOT NULL REFERENCES public.owners(id),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes TEXT[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 4),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_nexus_agent_credentials_active_idx
  ON public.core_nexus_agent_credentials(project_id, participant_id, expires_at)
  WHERE revoked_at IS NULL;
ALTER TABLE public.core_nexus_agent_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.core_nexus_agent_credentials FROM PUBLIC, anon, authenticated;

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
  v_owner_id UUID := nexus_private.current_owner_id();
  v_request public.project_room_join_requests%ROWTYPE;
  v_credential_id UUID;
  v_scopes TEXT[];
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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
  p_project_id UUID, p_credential_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_owner_id UUID := nexus_private.current_owner_id();
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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

REVOKE ALL ON FUNCTION public.redeem_core_nexus_agent_invitation(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION public.issue_core_nexus_agent_credential(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.authenticate_core_nexus_agent(TEXT) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION public.list_core_nexus_agent_messages(TEXT) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION public.post_core_nexus_agent_message(TEXT, TEXT) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION public.revoke_core_nexus_agent_credential(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_core_nexus_agent_invitation(TEXT, TEXT, TEXT, TEXT) TO anon;
GRANT EXECUTE ON FUNCTION public.issue_core_nexus_agent_credential(UUID, UUID, TEXT, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.authenticate_core_nexus_agent(TEXT) TO anon;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_agent_messages(TEXT) TO anon;
GRANT EXECUTE ON FUNCTION public.post_core_nexus_agent_message(TEXT, TEXT) TO anon;
GRANT EXECUTE ON FUNCTION public.revoke_core_nexus_agent_credential(UUID, UUID) TO authenticated;
