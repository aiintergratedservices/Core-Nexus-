-- Genuine agent collaboration: peer critique + coordinator synthesis (Phase 2).
-- Builds on the existing owner-mediated agent task queue (agent_tasks) and
-- attributed room messages. Critiques and syntheses are project-visible
-- records only; they grant no new permissions and never carry gateway
-- bearer tokens or provider keys. Disagreement is preserved in the
-- synthesis payload (see docs/PEER-CRITIQUE-DESIGN.md); the database
-- stores what the coordinator computed, it does not pick a winning side.
-- Migration file only: do not apply to a live database without the
-- reviewed deploy step. Rollback: drop the two tables and five functions
-- below (no existing table is altered).

CREATE TABLE IF NOT EXISTS public.peer_critiques (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  contribution_message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  reviewer_participant_id UUID NOT NULL REFERENCES public.participants(id),
  author_participant_id UUID NOT NULL REFERENCES public.participants(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('agree', 'challenge', 'question', 'needs_evidence')),
  comment TEXT NOT NULL CHECK (length(trim(comment)) BETWEEN 1 AND 4000),
  challenged_claim_ids TEXT[] NOT NULL DEFAULT '{}' CHECK (array_length(challenged_claim_ids, 1) IS NULL OR array_length(challenged_claim_ids, 1) <= 20),
  suggested_revision TEXT CHECK (suggested_revision IS NULL OR length(suggested_revision) <= 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT peer_critiques_no_self_review CHECK (reviewer_participant_id <> author_participant_id),
  CONSTRAINT peer_critiques_one_review_per_reviewer UNIQUE (contribution_message_id, reviewer_participant_id)
);
CREATE INDEX IF NOT EXISTS peer_critiques_project_created_idx
  ON public.peer_critiques(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS peer_critiques_task_idx
  ON public.peer_critiques(task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.collaboration_syntheses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 3),
  coordinator_participant_id UUID NOT NULL REFERENCES public.participants(id),
  synthesis JSONB NOT NULL CHECK (jsonb_typeof(synthesis) = 'object'),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'returned_for_revision')),
  review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS collaboration_syntheses_project_created_idx
  ON public.collaboration_syntheses(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS collaboration_syntheses_task_round_idx
  ON public.collaboration_syntheses(task_id, round);

ALTER TABLE public.peer_critiques ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collaboration_syntheses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.peer_critiques FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.collaboration_syntheses FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_core_nexus_peer_critique(
  p_project_id UUID,
  p_task_id UUID,
  p_contribution_message_id UUID,
  p_reviewer_participant_id UUID,
  p_verdict TEXT,
  p_comment TEXT,
  p_challenged_claim_ids TEXT[],
  p_suggested_revision TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_reviewer_owner UUID;
  v_reviewer_type TEXT;
  v_message public.messages%ROWTYPE;
  v_critique_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;
  IF p_verdict IS NULL OR p_verdict NOT IN ('agree', 'challenge', 'question', 'needs_evidence')
     OR p_comment IS NULL OR length(trim(p_comment)) NOT BETWEEN 1 AND 4000
     OR p_challenged_claim_ids IS NULL OR array_length(p_challenged_claim_ids, 1) > 20
     OR (p_verdict IN ('challenge', 'needs_evidence') AND array_length(p_challenged_claim_ids, 1) IS NULL)
     OR (p_suggested_revision IS NOT NULL AND length(p_suggested_revision) > 4000) THEN
    RAISE EXCEPTION 'Critique fields are invalid' USING ERRCODE = '22023';
  END IF;
  IF p_task_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_tasks t WHERE t.id = p_task_id AND t.project_id = p_project_id
  ) THEN
    RAISE EXCEPTION 'Task does not belong to this project' USING ERRCODE = '22023';
  END IF;

  SELECT owner_id, subject_type INTO v_reviewer_owner, v_reviewer_type
  FROM public.participants WHERE id = p_reviewer_participant_id;
  IF v_reviewer_owner IS DISTINCT FROM v_owner_id OR v_reviewer_type NOT IN ('agent', 'gateway')
     OR NOT nexus_private.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'Reviewer is not an owned agent project member' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_message FROM public.messages WHERE id = p_contribution_message_id;
  IF NOT FOUND OR v_message.project_id IS DISTINCT FROM p_project_id OR v_message.kind <> 'agent' THEN
    RAISE EXCEPTION 'Contribution message does not belong to this project' USING ERRCODE = 'P0002';
  END IF;
  IF v_message.participant_id = p_reviewer_participant_id THEN
    RAISE EXCEPTION 'An agent may not review its own contribution' USING ERRCODE = '42501';
  END IF;

  -- The reviewing agent's owner must have approved critique for the same
  -- purpose the contribution served. A critique without an active
  -- contribution delegation is not accepted.
  IF p_task_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_tasks t
    JOIN public.delegations d
      ON d.project_id = t.project_id
     AND d.owner_id = v_owner_id
     AND d.subject_participant_id = p_reviewer_participant_id
     AND d.purpose = t.purpose
     AND 'critique' = ANY(d.allowed_actions)
     AND d.revoked_at IS NULL AND d.expires_at > now()
    WHERE t.id = p_task_id
  ) THEN
    RAISE EXCEPTION 'Reviewing agent owner has not approved critique for this task scope' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.peer_critiques(
    project_id, task_id, contribution_message_id,
    reviewer_participant_id, author_participant_id,
    verdict, comment, challenged_claim_ids, suggested_revision
  ) VALUES (
    p_project_id, p_task_id, p_contribution_message_id,
    p_reviewer_participant_id, v_message.participant_id,
    p_verdict, trim(p_comment), coalesce(p_challenged_claim_ids, '{}'),
    nullif(trim(coalesce(p_suggested_revision, '')), '')
  ) RETURNING id INTO v_critique_id;

  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_owner_id, p_project_id, p_reviewer_participant_id,
    'peer_critique.submitted', v_critique_id, 'allowed',
    jsonb_build_object('contributionMessageId', p_contribution_message_id, 'verdict', p_verdict)
  );
  RETURN v_critique_id;
END
$$;

CREATE OR REPLACE FUNCTION public.list_core_nexus_peer_critiques(
  p_project_id UUID,
  p_task_id UUID
)
RETURNS TABLE (
  id UUID,
  project_id UUID,
  task_id UUID,
  contribution_message_id UUID,
  reviewer_participant_id UUID,
  reviewer_display_name TEXT,
  author_participant_id UUID,
  author_display_name TEXT,
  verdict TEXT,
  comment TEXT,
  challenged_claim_ids TEXT[],
  suggested_revision TEXT,
  created_at TIMESTAMPTZ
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
    SELECT c.id, c.project_id, c.task_id, c.contribution_message_id,
      c.reviewer_participant_id, r.display_name,
      c.author_participant_id, a.display_name,
      c.verdict, c.comment, c.challenged_claim_ids, c.suggested_revision, c.created_at
    FROM public.peer_critiques c
    JOIN public.participants r ON r.id = c.reviewer_participant_id
    JOIN public.participants a ON a.id = c.author_participant_id
    WHERE c.project_id = p_project_id
      AND (p_task_id IS NULL OR c.task_id IS NOT DISTINCT FROM p_task_id)
    ORDER BY c.created_at ASC
    LIMIT 200;
END
$$;

CREATE OR REPLACE FUNCTION public.save_core_nexus_collaboration_synthesis(
  p_project_id UUID,
  p_task_id UUID,
  p_round INTEGER,
  p_coordinator_participant_id UUID,
  p_synthesis JSONB,
  p_status TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_synthesis_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;
  IF p_round IS NULL OR p_round NOT BETWEEN 1 AND 3
     OR p_status IS NULL OR p_status NOT IN ('draft', 'pending_approval')
     OR p_synthesis IS NULL OR jsonb_typeof(p_synthesis) <> 'object'
     OR jsonb_typeof(p_synthesis->'findings') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_synthesis->'findings') > 50
     OR jsonb_typeof(p_synthesis->'openQuestions') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_synthesis->'openQuestions') > 20
     OR jsonb_typeof(p_synthesis->'unresolvedChallenges') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_synthesis->'unresolvedChallenges') > 20
     OR p_synthesis->>'recommendedAction' NOT IN ('approve', 'revise', 'human_decision')
     OR jsonb_typeof(p_synthesis->'round') IS DISTINCT FROM 'number'
     OR (p_synthesis->>'round')::int <> p_round THEN
    RAISE EXCEPTION 'Synthesis fields are invalid' USING ERRCODE = '22023';
  END IF;
  IF p_task_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_tasks t WHERE t.id = p_task_id AND t.project_id = p_project_id
  ) THEN
    RAISE EXCEPTION 'Task does not belong to this project' USING ERRCODE = '22023';
  END IF;
  IF NOT nexus_private.is_project_owner(p_project_id) THEN
    RAISE EXCEPTION 'Only the project owner may save a collaboration synthesis' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.collaboration_syntheses(
    project_id, task_id, round, coordinator_participant_id, synthesis, status
  ) VALUES (
    p_project_id, p_task_id, p_round, p_coordinator_participant_id, p_synthesis, p_status
  ) RETURNING id INTO v_synthesis_id;

  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_owner_id, p_project_id, p_coordinator_participant_id,
    'collaboration_synthesis.saved', v_synthesis_id, 'allowed',
    jsonb_build_object('round', p_round, 'status', p_status,
      'recommendedAction', p_synthesis->>'recommendedAction')
  );
  RETURN v_synthesis_id;
END
$$;

CREATE OR REPLACE FUNCTION public.review_core_nexus_collaboration_synthesis(
  p_synthesis_id UUID,
  p_approve BOOLEAN,
  p_note TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_id UUID;
  v_synthesis public.collaboration_syntheses%ROWTYPE;
  v_actor_participant_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  v_owner_id := nexus_private.current_owner_id();
  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity is required' USING ERRCODE = '42501';
  END IF;
  IF p_note IS NOT NULL AND length(p_note) > 2000 THEN
    RAISE EXCEPTION 'Review note is too long' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_synthesis FROM public.collaboration_syntheses WHERE id = p_synthesis_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Synthesis not found' USING ERRCODE = 'P0002'; END IF;
  IF v_synthesis.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Synthesis is not awaiting approval' USING ERRCODE = 'P0001';
  END IF;
  IF NOT nexus_private.is_project_owner(v_synthesis.project_id) THEN
    RAISE EXCEPTION 'Only the project owner may approve a collaboration synthesis' USING ERRCODE = '42501';
  END IF;
  SELECT pt.id INTO v_actor_participant_id
  FROM public.participants pt
  WHERE pt.owner_id = v_owner_id AND pt.subject_type = 'human'
  ORDER BY pt.created_at ASC LIMIT 1;

  UPDATE public.collaboration_syntheses
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'returned_for_revision' END,
      review_note = nullif(trim(coalesce(p_note, '')), ''),
      reviewed_at = now(), updated_at = now()
  WHERE id = p_synthesis_id;
  INSERT INTO public.audit_events(
    owner_id, project_id, actor_participant_id, event_type,
    resource_id, decision, metadata
  ) VALUES (
    v_owner_id, v_synthesis.project_id, v_actor_participant_id,
    'collaboration_synthesis.reviewed', p_synthesis_id,
    CASE WHEN p_approve THEN 'approved' ELSE 'returned' END,
    jsonb_build_object('round', v_synthesis.round)
  );
  RETURN p_synthesis_id;
END
$$;

CREATE OR REPLACE FUNCTION public.list_core_nexus_collaboration_syntheses(
  p_project_id UUID,
  p_task_id UUID
)
RETURNS TABLE (
  id UUID,
  project_id UUID,
  task_id UUID,
  round INTEGER,
  coordinator_participant_id UUID,
  coordinator_display_name TEXT,
  synthesis JSONB,
  status TEXT,
  review_note TEXT,
  created_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ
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
    SELECT s.id, s.project_id, s.task_id, s.round,
      s.coordinator_participant_id, p.display_name,
      s.synthesis, s.status, s.review_note, s.created_at, s.reviewed_at
    FROM public.collaboration_syntheses s
    JOIN public.participants p ON p.id = s.coordinator_participant_id
    WHERE s.project_id = p_project_id
      AND (p_task_id IS NULL OR s.task_id IS NOT DISTINCT FROM p_task_id)
    ORDER BY s.created_at DESC
    LIMIT 100;
END
$$;

REVOKE ALL ON FUNCTION public.submit_core_nexus_peer_critique(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT[], TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_core_nexus_peer_critiques(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_core_nexus_collaboration_synthesis(UUID, UUID, INTEGER, UUID, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_core_nexus_collaboration_synthesis(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_core_nexus_collaboration_syntheses(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_core_nexus_peer_critique(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT[], TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_peer_critiques(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_core_nexus_collaboration_synthesis(UUID, UUID, INTEGER, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_core_nexus_collaboration_synthesis(UUID, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_collaboration_syntheses(UUID, UUID) TO authenticated;

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'peer_critiques'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.peer_critiques;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'collaboration_syntheses'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.collaboration_syntheses;
    END IF;
  END IF;
END
$publication$;
