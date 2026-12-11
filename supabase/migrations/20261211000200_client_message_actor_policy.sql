-- Only humans and explicitly delegated agent representatives may append client messages.
-- Coordinator/system messages are reserved for trusted backend/service-role writers.

DROP POLICY IF EXISTS messages_insert_attributed_member ON public.messages;
CREATE POLICY messages_insert_attributed_member ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    nexus_private.is_project_member(project_id)
    AND kind IN ('human', 'agent')
    AND EXISTS (
      SELECT 1 FROM public.participants pt
      WHERE pt.id = participant_id
        AND pt.owner_id = nexus_private.current_owner_id()
        AND (
          (kind = 'human' AND pt.subject_type = 'human')
          OR
          (kind = 'agent'
            AND pt.subject_type IN ('agent', 'gateway')
            AND nexus_private.has_active_delegation(project_id, participant_id, 'contribute'))
        )
    )
  );
