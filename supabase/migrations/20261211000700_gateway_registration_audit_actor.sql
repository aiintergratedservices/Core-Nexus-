-- Correct audit attribution for gateway registration.
-- The human owner authorizes the registration; the gateway is the resource, not the actor.
CREATE OR REPLACE FUNCTION public.register_core_nexus_gateway_participant(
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  v_owner_id := nexus_private.current_owner_id();
  IF v_owner_id IS NULL OR NOT nexus_private.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'Only a project member can register their own local gateway participant'
      USING ERRCODE = '42501';
  END IF;

  IF p_gateway_id IS NULL OR length(trim(p_gateway_id)) = 0 OR length(p_gateway_id) > 256
     OR p_display_name IS NULL OR length(trim(p_display_name)) = 0 OR length(p_display_name) > 120 THEN
    RAISE EXCEPTION 'Gateway ID and display name are required within their length limits';
  END IF;

  v_actor_participant_id := public.ensure_core_nexus_participant();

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

REVOKE ALL ON FUNCTION public.register_core_nexus_gateway_participant(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_core_nexus_gateway_participant(UUID, TEXT, TEXT) TO authenticated;
