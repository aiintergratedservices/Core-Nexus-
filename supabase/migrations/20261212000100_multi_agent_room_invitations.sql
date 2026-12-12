-- Shared, multi-redeemer project invitations with owner-approved individual identities.
-- The invitation code is only a bootstrap challenge; it is never an API bearer credential.
CREATE TABLE IF NOT EXISTS public.project_room_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  created_by_owner_id UUID NOT NULL REFERENCES public.owners(id),
  code_hash TEXT NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  expires_at TIMESTAMPTZ NOT NULL,
  max_redemptions INTEGER NOT NULL DEFAULT 25 CHECK (max_redemptions BETWEEN 1 AND 100),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (redemption_count >= 0 AND redemption_count <= max_redemptions),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS project_room_invitations_project_idx
  ON public.project_room_invitations(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.project_room_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID NOT NULL REFERENCES public.project_room_invitations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  requester_owner_id UUID NOT NULL REFERENCES public.owners(id),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('agent', 'gateway')),
  external_subject TEXT NOT NULL CHECK (length(trim(external_subject)) BETWEEN 1 AND 256),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  participant_id UUID REFERENCES public.participants(id),
  reviewed_by_owner_id UUID REFERENCES public.owners(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(invitation_id, requester_owner_id, subject_type, external_subject)
);

CREATE INDEX IF NOT EXISTS project_room_join_requests_project_status_idx
  ON public.project_room_join_requests(project_id, status, created_at);

ALTER TABLE public.project_room_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_room_join_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_room_invitations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.project_room_join_requests FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_core_nexus_room_invitation(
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
  v_owner_id UUID := nexus_private.current_owner_id();
  v_invitation_id UUID;
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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
  v_owner_id UUID := public.ensure_core_nexus_owner();
  v_invitation public.project_room_invitations%ROWTYPE;
  v_existing public.project_room_join_requests%ROWTYPE;
  v_request_id UUID;
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL THEN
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

CREATE OR REPLACE FUNCTION public.list_core_nexus_room_join_requests(p_project_id UUID)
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
  IF auth.uid() IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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
  p_project_id UUID,
  p_request_id UUID,
  p_approve BOOLEAN
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id();
  v_request public.project_room_join_requests%ROWTYPE;
  v_participant_id UUID;
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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
  p_project_id UUID,
  p_invitation_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id();
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL OR NOT nexus_private.is_project_owner(p_project_id) THEN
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

REVOKE ALL ON FUNCTION public.create_core_nexus_room_invitation(UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.redeem_core_nexus_room_invitation(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_core_nexus_room_join_requests(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_core_nexus_room_join_request(UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revoke_core_nexus_room_invitation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_core_nexus_room_invitation(UUID, TEXT, TEXT, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_core_nexus_room_invitation(TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_room_join_requests(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_core_nexus_room_join_request(UUID, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_core_nexus_room_invitation(UUID, UUID) TO authenticated;
