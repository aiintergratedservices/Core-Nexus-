-- Durable, owner-attributed checkpoints for interrupted or rate-limited agent tasks.
-- Checkpoints preserve task progress; they do not grant new permissions or change task ownership.
CREATE TABLE IF NOT EXISTS public.agent_task_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL UNIQUE REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES public.participants(id),
  owner_id UUID NOT NULL REFERENCES public.owners(id),
  checkpoint JSONB NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_task_checkpoints_project_updated_idx
  ON public.agent_task_checkpoints(project_id, updated_at DESC);

ALTER TABLE public.agent_task_checkpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_task_checkpoints FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_core_nexus_agent_task_checkpoint(
  p_task_id UUID,
  p_checkpoint JSONB
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id();
  v_task public.agent_tasks%ROWTYPE;
  v_target_owner UUID;
  v_checkpoint_id UUID;
  v_array_name TEXT;
  v_array_limit INTEGER;
  v_item JSONB;
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL THEN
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
     OR NOT nexus_private.is_project_member(v_task.project_id)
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

CREATE OR REPLACE FUNCTION public.get_core_nexus_agent_task_checkpoint(p_task_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID := nexus_private.current_owner_id();
  v_project_id UUID;
  v_requester_owner UUID;
  v_target_owner UUID;
  v_checkpoint JSONB;
BEGIN
  IF auth.uid() IS NULL OR v_owner_id IS NULL THEN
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
     AND NOT nexus_private.is_project_owner(v_project_id) THEN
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

CREATE OR REPLACE FUNCTION public.list_core_nexus_project_agent_task_checkpoints(p_project_id UUID)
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
  IF auth.uid() IS NULL OR NOT nexus_private.is_project_member(p_project_id) THEN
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

REVOKE ALL ON FUNCTION public.save_core_nexus_agent_task_checkpoint(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_core_nexus_agent_task_checkpoint(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_core_nexus_project_agent_task_checkpoints(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_core_nexus_agent_task_checkpoint(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_core_nexus_agent_task_checkpoint(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_project_agent_task_checkpoints(UUID) TO authenticated;
