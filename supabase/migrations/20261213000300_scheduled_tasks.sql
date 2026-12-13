-- One-shot scheduled tasks for the durable relay (R5).
-- No scheduling concept exists on main. This adds an optional `run_at` to
-- the existing owner-mediated queue: a task created with `run_at` in the
-- future is stored but is not claimable until its scheduled time arrives.
-- All existing rules are unchanged: expiry is still capped at
-- now() + 24 hours, `run_at` must fall inside that window, the exact-purpose
-- `contribute` delegation is still re-checked at claim, and claim/complete/
-- fail/cancel remain owner-JWT-only. No recurring schedules in v1 (see
-- docs/RELAY-DECISIONS.md Q11/Q12 and docs/RELAY-RECONCILIATION.md §D.5).
-- The relay's stale-task detection ignores not-yet-due tasks (run_at > now).

ALTER TABLE public.agent_tasks ADD COLUMN IF NOT EXISTS run_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS agent_tasks_target_due_idx
  ON public.agent_tasks(target_participant_id, status, run_at, expires_at);

-- create: same checks as before, plus optional p_run_at (default NULL = due
-- immediately, current behaviour). Replaces the 20261211000800 version.
-- NOTE: the new signature has 7 arguments, so the old 6-argument version
-- is dropped first (CREATE OR REPLACE cannot change a signature).
DROP FUNCTION IF EXISTS public.create_core_nexus_agent_task(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ);
CREATE OR REPLACE FUNCTION public.create_core_nexus_agent_task(
  p_project_id UUID,
  p_requester_participant_id UUID,
  p_target_participant_id UUID,
  p_purpose TEXT,
  p_input TEXT,
  p_expires_at TIMESTAMPTZ,
  p_run_at TIMESTAMPTZ DEFAULT NULL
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;
  IF p_purpose IS NULL OR length(trim(p_purpose)) NOT BETWEEN 1 AND 500
     OR p_input IS NULL OR length(p_input) NOT BETWEEN 1 AND 4000
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '24 hours' THEN
    RAISE EXCEPTION 'Task fields or expiry are invalid' USING ERRCODE = '22023';
  END IF;
  IF p_run_at IS NOT NULL AND (p_run_at <= now() OR p_run_at > p_expires_at) THEN
    RAISE EXCEPTION 'Scheduled run time must be in the future and within task expiry' USING ERRCODE = '22023';
  END IF;

  SELECT owner_id, subject_type INTO v_requester_owner, v_requester_type
  FROM public.participants WHERE id = p_requester_participant_id;
  IF v_requester_owner IS DISTINCT FROM v_owner_id OR v_requester_type <> 'human'
     OR NOT nexus_private.is_project_member(p_project_id) THEN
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
    purpose, input, expires_at, run_at
  ) VALUES (
    p_project_id, p_requester_participant_id, p_target_participant_id,
    trim(p_purpose), p_input, p_expires_at, p_run_at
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

-- claim: same owner-only atomic claim as before, plus the due-gate: a task
-- whose run_at is still in the future is not claimable yet.
CREATE OR REPLACE FUNCTION public.claim_core_nexus_agent_task(p_task_id UUID)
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner FROM public.participants WHERE id = v_task.target_participant_id;
  IF v_target_owner IS DISTINCT FROM v_owner_id OR NOT nexus_private.is_project_member(v_task.project_id) THEN
    RAISE EXCEPTION 'Only an active project member who owns the target agent may claim this task' USING ERRCODE = '42501';
  END IF;
  IF v_task.status <> 'queued' OR v_task.expires_at <= now() THEN
    IF v_task.status = 'queued' AND v_task.expires_at <= now() THEN
      UPDATE public.agent_tasks SET status = 'expired', updated_at = now() WHERE id = p_task_id;
    END IF;
    RAISE EXCEPTION 'Task is no longer claimable' USING ERRCODE = 'P0001';
  END IF;
  IF v_task.run_at IS NOT NULL AND v_task.run_at > now() THEN
    RAISE EXCEPTION 'Task is not due yet' USING ERRCODE = 'P0001';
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

-- Task visibility now also reports run_at so the relay (and owners) can
-- distinguish scheduled / due / waiting work. Replaces the 00100 version.
-- NOTE: CREATE OR REPLACE cannot change a return type, so the 00100
-- version is dropped first.
DROP FUNCTION IF EXISTS public.list_core_nexus_agent_tasks(TEXT);
CREATE OR REPLACE FUNCTION public.list_core_nexus_agent_tasks(p_token_hash TEXT)
RETURNS TABLE (
  id UUID, project_id UUID, purpose TEXT, input TEXT,
  status TEXT, failure_code TEXT, expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ, claimed_at TIMESTAMPTZ, run_at TIMESTAMPTZ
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
  SELECT t.id, t.project_id, t.purpose, t.input, t.status, t.failure_code,
         t.expires_at, t.created_at, t.claimed_at, t.run_at
  FROM public.agent_tasks t
  WHERE t.target_participant_id = v_agent.participant_id
    AND t.status IN ('queued', 'claimed')
  ORDER BY t.created_at ASC LIMIT 100;
END
$$;

REVOKE ALL ON FUNCTION public.create_core_nexus_agent_task(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_core_nexus_agent_task(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;
REVOKE ALL ON FUNCTION public.list_core_nexus_agent_tasks(TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_agent_tasks(TEXT) TO anon;
