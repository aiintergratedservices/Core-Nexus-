-- Owner-approved asynchronous task handoff for agents represented in shared rooms.
-- Agent owners keep their gateway tokens and execute tasks on their own devices.
CREATE TABLE IF NOT EXISTS public.agent_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  requester_participant_id UUID NOT NULL REFERENCES public.participants(id),
  target_participant_id UUID NOT NULL REFERENCES public.participants(id),
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 1 AND 500),
  input TEXT NOT NULL CHECK (length(input) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','claimed','completed','failed','cancelled','expired')),
  failure_code TEXT CHECK (failure_code IS NULL OR length(failure_code) <= 64),
  result_message_id UUID REFERENCES public.messages(id),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_tasks_project_created_idx
  ON public.agent_tasks(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_target_status_idx
  ON public.agent_tasks(target_participant_id, status, expires_at);

ALTER TABLE public.agent_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS agent_tasks_select_project_member ON public.agent_tasks;
CREATE POLICY agent_tasks_select_project_member ON public.agent_tasks
  FOR SELECT TO authenticated
  USING (nexus_private.is_project_member(project_id));
REVOKE ALL ON public.agent_tasks FROM anon, authenticated;
GRANT SELECT ON public.agent_tasks TO authenticated;

CREATE OR REPLACE FUNCTION public.create_core_nexus_agent_task(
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

CREATE OR REPLACE FUNCTION public.complete_core_nexus_agent_task(p_task_id UUID, p_output TEXT)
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  IF p_output IS NULL OR length(p_output) NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'Agent output must contain 1 to 100000 characters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_task FROM public.agent_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found' USING ERRCODE = 'P0002'; END IF;
  SELECT owner_id INTO v_target_owner FROM public.participants WHERE id = v_task.target_participant_id;
  IF v_target_owner IS DISTINCT FROM v_owner_id OR NOT nexus_private.is_project_member(v_task.project_id) THEN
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

CREATE OR REPLACE FUNCTION public.fail_core_nexus_agent_task(p_task_id UUID, p_failure_code TEXT)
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

CREATE OR REPLACE FUNCTION public.cancel_core_nexus_agent_task(p_task_id UUID)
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
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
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
  ) AND NOT nexus_private.is_project_owner(v_task.project_id) THEN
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

REVOKE ALL ON FUNCTION public.create_core_nexus_agent_task(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_core_nexus_agent_task(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_core_nexus_agent_task(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fail_core_nexus_agent_task(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_core_nexus_agent_task(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_core_nexus_agent_task(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_core_nexus_agent_task(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_core_nexus_agent_task(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fail_core_nexus_agent_task(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_core_nexus_agent_task(UUID) TO authenticated;

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'agent_tasks'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.agent_tasks;
  END IF;
END
$publication$;

-- Expose only safe delegation metadata to project members so requesters can see
-- which represented agents have opted into a purpose. Private data references,
-- consent receipts, provider allowlists, and owner IDs remain hidden.
CREATE OR REPLACE FUNCTION public.list_core_nexus_project_agent_grants(p_project_id UUID)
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
  IF auth.uid() IS NULL OR NOT nexus_private.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'Project membership is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT d.id, d.subject_participant_id, d.purpose, d.allowed_actions, d.expires_at, d.revoked_at
    FROM public.delegations d
    WHERE d.project_id = p_project_id
    ORDER BY d.created_at DESC;
END
$$;
REVOKE ALL ON FUNCTION public.list_core_nexus_project_agent_grants(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_project_agent_grants(UUID) TO authenticated;
