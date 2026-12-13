-- Read-only agent task visibility for the durable relay (v1 watchdog scope).
-- An agent credential can already read room messages and post room messages.
-- It could not see tasks assigned to it, so a relay running as an agent could
-- not detect stale queued work. This migration closes exactly that gap: a
-- narrow SECURITY DEFINER RPC, authenticated the same way as
-- list_core_nexus_agent_messages, returning only the calling agent's own
-- open tasks. It adds NO claim/complete/fail surface: all five task RPCs
-- remain owner-JWT-only by design (see docs/RELAY-DECISIONS.md Q6).
-- Migration number: confirm 20261213000100 is still free at apply time.
-- Known claims at draft time: 20261212000400 (peer critique, file-only on
-- feat/peer-critique-synthesis), 20261212000500 (Phase 2 durable-run draft).

CREATE OR REPLACE FUNCTION public.list_core_nexus_agent_tasks(p_token_hash TEXT)
RETURNS TABLE (
  id UUID, project_id UUID, purpose TEXT, input TEXT,
  status TEXT, failure_code TEXT, expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ, claimed_at TIMESTAMPTZ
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
         t.expires_at, t.created_at, t.claimed_at
  FROM public.agent_tasks t
  WHERE t.target_participant_id = v_agent.participant_id
    AND t.status IN ('queued', 'claimed')
  ORDER BY t.created_at ASC LIMIT 100;
END
$$;

REVOKE ALL ON FUNCTION public.list_core_nexus_agent_tasks(TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_agent_tasks(TEXT) TO anon;

-- Cursor support for room messages (R2): the existing list RPC returns the
-- last 100 rows with no pagination, so a relay cannot catch up reliably
-- after an offline period. Optional (created_at, id) cursor parameters,
-- backward compatible (both NULL = current behaviour). Message ids are
-- random UUIDs, so the composite (created_at, id) is the cursor.
-- NOTE: CREATE OR REPLACE cannot change a function signature, so the
-- original 1-argument version is dropped first.
DROP FUNCTION IF EXISTS public.list_core_nexus_agent_messages(TEXT);
CREATE OR REPLACE FUNCTION public.list_core_nexus_agent_messages(
  p_token_hash TEXT,
  p_after_created_at TIMESTAMPTZ DEFAULT NULL,
  p_after_id UUID DEFAULT NULL
)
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
  FROM public.messages m
  WHERE m.project_id = v_agent.project_id
    AND (p_after_created_at IS NULL OR p_after_id IS NULL
         OR (m.created_at, m.id) > (p_after_created_at, p_after_id))
  ORDER BY m.created_at ASC, m.id ASC LIMIT 100;
END
$$;

REVOKE ALL ON FUNCTION public.list_core_nexus_agent_messages(TEXT, TIMESTAMPTZ, UUID) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.list_core_nexus_agent_messages(TEXT, TIMESTAMPTZ, UUID) TO anon;
