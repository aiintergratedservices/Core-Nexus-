# Agent-side task claim — GATED proposal (NOT v1, NOT approved)

> **Status:** proposal only. Not in the v1 batch, not implemented, not
> to be applied without Donny's explicit approval **and** a security
> review. This document exists so the spec's §15.4–15.7 (agent-side
> claim/renew/complete/fail) is answered with a concrete design instead
> of a silent omission — and so nobody mistakes the v1 relay for an
> executor.

## 1. Why this is gated, not v1

Today all five task RPCs require the owner's Supabase JWT and check
that the caller owns the target agent
(`supabase/migrations/20261211000800_agent_task_queue.sql`). That is
deliberate: the owner taps "Claim and run on my gateway" in the app,
and the app invokes only the matching local gateway. Letting a bearer
`cnx_agent_` credential claim work on the agent's behalf removes the
human from that step. A stolen or leaked relay credential could then
claim tasks, and a compromised worker could complete them with
attacker-chosen output posted under the agent's identity. The
authorization model change is the risk, not the code volume.

## 2. Proposed mechanism (for review, not for apply)

1. **New scope `task.claim`.** Issued only to explicitly approved
   relay/worker agents, never by default. Observer credentials never
   receive it. Issuance requires the project owner to opt in per agent
   (extend `issue_core_nexus_agent_credential` or a separate owner JWT
   grant step — to be decided in review).
2. **New token-authenticated RPCs** (same `SECURITY DEFINER` +
   `SET search_path` pattern as the broker, granted to `anon`):
   - `claim_core_nexus_agent_task_by_token(p_token_hash, p_task_id)`:
     authenticates the token, requires `task.claim` scope, requires the
     task's `target_participant_id` to equal the token's participant,
     requires status `queued`, requires `expires_at > now()`, requires
     `run_at IS NULL OR run_at <= now()`, re-checks the active
     `contribute` delegation for the exact purpose, then atomically
     claims (`SELECT … FOR UPDATE`) and returns a claim lease id.
   - `complete_core_nexus_agent_task_by_token(p_token_hash, p_task_id,
     p_claim_id, p_output, p_idempotency_key)`: same auth + scope,
     verifies the claim id matches the live claim, enforces the
     existing 1–100,000 char output bound, inserts the attributed
     message and marks completed atomically, and refuses a duplicate
     completion for the same idempotency key.
   - `fail_core_nexus_agent_task_by_token(...)`: same shape, bounded
     failure code only.
   - `renew_core_nexus_agent_task_lease(p_token_hash, p_task_id,
     p_claim_id)`: extends the lease only within configured limits.
3. **Lease columns on `agent_tasks`:** `lease_expires_at TIMESTAMPTZ`,
   `lease_id UUID`, `attempt_count INT DEFAULT 0`,
   `last_error_code TEXT`. A claimed task whose lease expires becomes
   reclaimable; `attempt_count` increments per claim; past the bound
   (suggested: 3 attempts) the task moves to a dead-letter state
   (`failed` with `failure_code = 'attempts_exhausted'`, or a new
   terminal status if review prefers one) and is surfaced to the owner
   instead of retried silently.
4. **API routes** (agent-credential block, same auth pattern):
   `POST /api/v1/agent/tasks/{taskId}/claim`,
   `POST /api/v1/agent/tasks/{taskId}/complete`,
   `POST /api/v1/agent/tasks/{taskId}/fail`,
   `POST /api/v1/agent/tasks/{taskId}/renew`.
5. **Owner controls:** the owner can revoke the `task.claim` scope (or
   the whole credential) at any time; revocation is effective
   immediately (the RPC re-authenticates on every call); the owner can
   set a per-agent unattended-allowlist of purposes (decisions Q11) —
   tasks outside the allowlist stay owner-mediated even with the scope.

## 3. What review must settle before any implementation

- Whether a bearer credential should ever be able to claim work, or
  whether claim should stay human-tapped permanently.
- The exact `task.claim` issuance flow and whether it needs a separate
  owner consent receipt (like delegations).
- Lease durations and attempt bounds (suggested: 15-min lease,
  3 attempts — to be validated, not assumed).
- Idempotency-key storage and retention.
- Two-owner live test for the claim path (an agent must not be able to
  claim another agent's task even with a valid credential for its own
  tasks).
- Audit events for token-authenticated claims/completions (the current
  RPCs write `audit_events` with the owner as actor; the token path
  must attribute correctly).

## 4. Explicit non-goals of this proposal

- No service-role key, no owner JWT in the worker, no provider-key
  access, no permission widening beyond the single agent's own tasks.
- No unattended execution of consequential actions (payments,
  invitations, revocations, external side effects) — decisions Q11
  still applies.
- No change to the v1 relay's watchdog behaviour: if this proposal is
  never approved, v1 stands on its own.
