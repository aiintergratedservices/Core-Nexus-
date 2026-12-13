-- Agent presence leases for the durable relay (R5).
-- No presence concept exists on main: this adds one row per agent, upserted
-- by a narrow SECURITY DEFINER RPC authenticated by the agent's own token
-- hash. The RPC can only write the calling agent's own presence row; it
-- cannot touch another agent, cannot widen scopes, and cannot read other
-- agents' rows. Owners read presence through the JWT-side RPC below, which
-- requires project membership. RLS is enabled with no direct grants, the
-- same pattern as core_nexus_agent_credentials.
-- Lease: 15 minutes from check-in. The server derives online/offline from
-- lease expiry; a worker must never be able to set itself online
-- indefinitely. Presence is a statement of recent availability, not proof
-- of capability.

CREATE TABLE IF NOT EXISTS public.core_nexus_agent_presence (
  participant_id UUID PRIMARY KEY REFERENCES public.participants(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('online', 'busy', 'idle', 'offline', 'paused', 'degraded')),
  capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_checkin_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_nexus_agent_presence_project_idx
  ON public.core_nexus_agent_presence(project_id, lease_expires_at);
ALTER TABLE public.core_nexus_agent_presence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.core_nexus_agent_presence FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_core_nexus_agent_presence(
  p_token_hash TEXT,
  p_status TEXT,
  p_capabilities JSONB DEFAULT '{}'::jsonb
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agent RECORD;
  v_lease TIMESTAMPTZ := now() + interval '15 minutes';
BEGIN
  SELECT * INTO v_agent FROM public.authenticate_core_nexus_agent(p_token_hash);
  IF NOT FOUND OR NOT ('room.read' = ANY(v_agent.scopes)) THEN
    RAISE EXCEPTION 'Agent credential scope denied' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('online', 'busy', 'idle', 'offline', 'paused', 'degraded') THEN
    RAISE EXCEPTION 'Invalid presence status' USING ERRCODE = '22023';
  END IF;
  IF p_capabilities IS NULL OR jsonb_typeof(p_capabilities) <> 'object'
     OR length(p_capabilities::text) > 4000 THEN
    RAISE EXCEPTION 'Invalid presence capabilities' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.core_nexus_agent_presence(
    participant_id, project_id, status, capabilities, last_checkin_at,
    lease_expires_at, updated_at
  ) VALUES (
    v_agent.participant_id, v_agent.project_id, p_status, p_capabilities,
    now(), v_lease, now()
  )
  ON CONFLICT (participant_id) DO UPDATE SET
    project_id = EXCLUDED.project_id,
    status = EXCLUDED.status,
    capabilities = EXCLUDED.capabilities,
    last_checkin_at = EXCLUDED.last_checkin_at,
    lease_expires_at = EXCLUDED.lease_expires_at,
    updated_at = EXCLUDED.updated_at;
  RETURN v_lease;
END
$$;
REVOKE ALL ON FUNCTION public.record_core_nexus_agent_presence(TEXT, TEXT, JSONB) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.record_core_nexus_agent_presence(TEXT, TEXT, JSONB) TO anon;

CREATE OR REPLACE FUNCTION public.list_core_nexus_project_agent_presence(p_project_id UUID)
RETURNS TABLE (
  participant_id UUID, display_name TEXT, status TEXT,
  capabilities JSONB, last_checkin_at TIMESTAMPTZ, lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT nexus_private.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'Project membership is required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT pr.participant_id, p.display_name, pr.status, pr.capabilities,
         pr.last_checkin_at, pr.lease_expires_at
  FROM public.core_nexus_agent_presence pr
  JOIN public.participants p ON p.id = pr.participant_id
  WHERE pr.project_id = p_project_id
  ORDER BY pr.last_checkin_at DESC;
END
$$;
REVOKE ALL ON FUNCTION public.list_core_nexus_project_agent_presence(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_project_agent_presence(UUID) TO authenticated;
