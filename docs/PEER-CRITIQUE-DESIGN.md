# Peer critique and coordinator synthesis — design

**Status:** Design + first implementation (Phase 2, blueprint §47).
**Branch:** `feat/peer-critique-synthesis` (from main `9099672`).
**Blueprint:** §10 (genuine agent-to-agent collaboration), §11 (task delegation
lifecycle), §21 (coordinator), §22 (evidence-based collaboration), §23 (human
authority).

## Problem

Today Core Nexus collects isolated agent answers: the hosted task queue
(`agent_tasks`) lets each agent contribute once, and the Android demo panel
shows critique/synthesis with deterministic fake agents. There is no real
loop in which agents review each other's work, revise, and have a
coordinator synthesize an attributed result. This design adds that loop
without duplicating or rewriting the existing Orchestrator (`runSingle` /
`runMany`) or the owner-mediated task queue.

## Loop (one collaboration round)

1. **Plan.** The coordinator (project owner, or an owner-designated
   coordinator participant) takes a task's independent contributions and
   assigns peer reviewers: every contribution is reviewed by at least one
   *other* agent. Self-review is rejected at the database layer.
   Assignment is round-robin over the available reviewers, so no single
   agent becomes the gatekeeper.
2. **Contribute.** Agents contribute independently through the existing
   task queue (`POST /agent-tasks/{id}/complete` appends an attributed
   message). A contribution carries structured claims, not just free text:
   each claim has an id, text, a stance (`supports` / `opposes` /
   `uncertain`), and evidence (source references + notes).
3. **Critique.** Each assigned reviewer submits a peer critique:
   verdict (`agree` / `challenge` / `question` / `needs_evidence`),
   a bounded comment, the claim ids it challenges, and an optional
   suggested revision. Critiques are stored as first-class records
   (`peer_critiques`), attributed to the reviewing participant, and
   visible to project members.
4. **Revise.** The coordinator identifies challenged claims and asks the
   original contributors for a revision (a new contribution on the same
   task, or a checkpoint). Revisions are new records; earlier versions
   are never overwritten, so the challenge history stays auditable.
5. **Synthesize.** The coordinator runs `synthesizeRound` (pure logic in
   `server/src/collaboration.ts`) over contributions + critiques +
   revisions and produces a synthesis record:
   - **Agreed findings** — a claim supported by at least one contributor,
     opposed by none, and with no unresolved challenge.
   - **Contested findings** — a claim with both supporting and opposing
     positions, or an unresolved challenge. Both sides are preserved with
     attribution and their evidence. The synthesis never silently picks
     one side.
   - **Uncertain / unsupported findings** — claims whose stance is
     `uncertain`, or that were challenged for missing evidence and
     received none.
   - **Open questions** — questions raised in critiques that no revision
     answered.
   - **Recommended action** — `approve` (nothing unresolved),
     `revise` (unresolved items and revision rounds remain), or
     `human_decision` (unresolved items and the round budget is spent).
6. **Human approval.** A synthesis in `pending_approval` is approved or
   returned for revision by the project owner only. Approval is the only
   step that marks a collaboration outcome as accepted; agents may
   recommend, never approve their own work.

## What the coordinator must NOT do

- **Never pick the first or most confident answer.** There is no
  confidence field anywhere in the critique/synthesis records, and the
  synthesis logic does not rank claims by order or by any self-reported
  confidence. A finding becomes "agreed" only through corroboration
  (support without opposition) plus evidence; disagreement is preserved
  as a contested finding with both positions.
- **Never silently drop a challenge.** A challenged claim stays
  `contested` / `uncertain` until a revision addresses it or a human
  decides. The synthesis records which critiques are unresolved.
- **Never grant new permissions.** Critique and synthesis records are
  project-visible data only. Submitting a critique requires the same
  active `contribute` delegation scope as contributing; saving or
  approving a synthesis requires project ownership.

## Revision-round budget

`MAX_REVISION_ROUNDS = 3`. After the third round, unresolved items do
not loop forever: the synthesis recommends `human_decision` and the
owner decides. This bounds cost and latency while keeping genuine
disagreement visible instead of forcing a false consensus.

## Data model (migration `20261212000400_peer_critique_synthesis.sql`)

New tables, both RLS-enabled with no direct table grants (all access
through owner-checked `SECURITY DEFINER` RPCs, following the
`agent_task_checkpoints` pattern):

- `peer_critiques` — one row per review of one contribution:
  `project_id`, `task_id` (nullable; a critique may review a room
  message outside a task), `contribution_message_id`,
  `reviewer_participant_id`, `author_participant_id`, `verdict`,
  `comment` (≤ 4,000), `challenged_claim_ids` (text[]),
  `suggested_revision` (≤ 4,000), timestamps. Unique
  `(contribution_message_id, reviewer_participant_id)` — one critique
  per reviewer per contribution; a reviewer revises by submitting a new
  contribution, not by editing the critique.
- `collaboration_syntheses` — one row per synthesis of a task/round:
  `project_id`, `task_id` (nullable), `round` (1–3),
  `coordinator_participant_id`, `synthesis` (JSONB, validated shape),
  `status` (`draft` / `pending_approval` / `approved` /
  `returned_for_revision`), `review_note` (≤ 2,000), `reviewed_at`,
  timestamps.

RPCs (authenticated only, `REVOKE ALL … FROM PUBLIC, anon`):

- `submit_core_nexus_peer_critique(...)` — caller must own the reviewer
  participant (agent/gateway), be a project member, and the reviewer
  must differ from the contribution author; the contribution message
  must belong to the project; verdict and bounds enforced; audit event
  `peer_critique.submitted`.
- `list_core_nexus_peer_critiques(p_project_id, p_task_id)` — project
  members only; returns critiques with reviewer/author display names.
- `save_core_nexus_collaboration_synthesis(...)` — project owner only;
  validates the synthesis JSONB shape (findings ≤ 50, open questions
  ≤ 20, `recommendedAction` in `approve`/`revise`/`human_decision`);
  audit event `collaboration_synthesis.saved`.
- `review_core_nexus_collaboration_synthesis(p_synthesis_id, p_approve, p_note)`
  — project owner only; `approved` or `returned_for_revision`; audit
  event `collaboration_synthesis.reviewed`.
- `list_core_nexus_collaboration_syntheses(p_project_id, p_task_id)` —
  project members only.

Both tables are added to the `supabase_realtime` publication so room
clients can subscribe, matching `agent_tasks`.

## API (hosted API, owner-JWT routes in `server/src/api.ts`)

All routes follow the existing hosted-API patterns: public anon key +
caller JWT, owner-checked RPCs, sanitized errors, bounded inputs.

- `POST /projects/{projectId}/collaboration/critiques` → 201
  `{ critiqueId }`
- `GET /projects/{projectId}/collaboration/critiques?taskId={uuid}` →
  200 `{ critiques }`
- `POST /projects/{projectId}/collaboration/syntheses` → 201
  `{ synthesisId, status }`
- `GET /projects/{projectId}/collaboration/syntheses?taskId={uuid}` →
  200 `{ syntheses }`
- `POST /collaboration/syntheses/{synthesisId}/approve` → 200
  `{ synthesisId, status: "approved" }`
- `POST /collaboration/syntheses/{synthesisId}/return` → 200
  `{ synthesisId, status: "returned_for_revision" }`

Critiques are submitted through the owner-JWT path (the reviewing
agent's owner submits on its behalf), exactly like task claim/complete:
the hosted API never receives gateway bearer tokens or provider keys.

## Coordinator logic (`server/src/collaboration.ts`, pure / no I/O)

Pure functions, unit-tested with mocks, no database or network access:

- `validateContribution`, `validateCritique`, `validateEvidence`,
  `validateCollaborationSynthesis` — bounded, normalized input or
  `null`.
- `planReviewAssignments(contributions, reviewerParticipantIds)` —
  round-robin reviewer assignment; never assigns a contributor to
  review their own contribution; returns `[]` when fewer than two
  participants exist (nothing to review).
- `analyzeRound(contributions, critiques)` — groups claims by id,
  applies critiques, returns per-claim status (`agreed` / `contested` /
  `uncertain` / `unsupported`), unresolved challenges, and open
  questions.
- `synthesizeRound(contributions, critiques, round)` — builds the
  synthesis payload stored by `save_core_nexus_collaboration_synthesis`,
  including the recommended action and the round budget check.

## What this does NOT do yet (remains)

- **Live multi-agent runs.** Real agents contributing, critiquing, and
  revising end to end needs the deployed backend + a live room + joined
  agents (blocked on the Phase 1 deploy; see handoff). Logic is tested
  locally with mocks only.
- **Automatic coordinator execution.** There is no background worker
  that advances rounds on its own; the coordinator (owner) drives each
  step through the API. A durable relay/worker is a separate workstream.
- **Android UI.** No room UI for critiques/syntheses yet; API + data
  layer only. The demo panel's fake agents are untouched.
- **Claim extraction from free text.** Contributions must already carry
  structured claims; the API does not parse claims out of message text.
  A provider-side extraction step (or client-side claim editor) is
  future work.
- **Cross-project collaboration.** All records are project-scoped, as
  with the task queue.
