-- Permit either the agent owner or the project owner to revoke a scoped delegation.
-- The function changes only revoked_at and writes an audit event; callers cannot edit scope.
CREATE OR REPLACE FUNCTION public.revoke_core_nexus_delegation(p_delegation_id UUID)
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  v_current_owner_id := nexus_private.current_owner_id();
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
     AND NOT nexus_private.is_project_owner(v_project_id) THEN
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

REVOKE ALL ON FUNCTION public.revoke_core_nexus_delegation(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_core_nexus_delegation(UUID) TO authenticated;
