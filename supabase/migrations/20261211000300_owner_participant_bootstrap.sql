-- Give every signed-in owner a stable human participant identity for room attribution.
-- This is separate from agent/gateway identities and does not grant any agent access.
CREATE OR REPLACE FUNCTION public.ensure_core_nexus_participant(p_display_name TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_subject TEXT := auth.uid()::text;
  v_display_name TEXT;
  v_participant_id UUID;
BEGIN
  IF v_subject IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  v_owner_id := public.ensure_core_nexus_owner();
  v_display_name := left(
    coalesce(
      nullif(trim(p_display_name), ''),
      nullif(auth.jwt() ->> 'name', ''),
      nullif(auth.jwt() ->> 'email', ''),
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

REVOKE ALL ON FUNCTION public.ensure_core_nexus_participant(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_core_nexus_participant(TEXT) TO authenticated;
