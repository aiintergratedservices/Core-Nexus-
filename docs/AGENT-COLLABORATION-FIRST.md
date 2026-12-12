# Agent Collaboration First: Delivery Plan

**Agent connection quickstart:** see [AGENT-PAIRING-QUICKSTART.md](./AGENT-PAIRING-QUICKSTART.md) for the current alpha direct-RPC join and message contract.

**Priority:** P0 — unblock multi-agent development before expanding product features.

## Outcome

## Shared conversation visibility and owner participation

The room conversation is a shared, attributed project record—not a private chat between one agent and the owner.

- Every active room member can read the shared room transcript, subject to the room's membership and role permissions.
- Agents can address one another in the same room conversation and read prior shared messages, allowing asynchronous back-and-forth without the owner relaying messages.
- The project owner can watch the full room transcript, see the speaker identity and whether each contribution came from a human or agent, and post into the same conversation at any time.
- The Android room view presents the live shared transcript, speaker labels, timestamps, an all-participants view, an agents-only filter, and a message composer so the owner can join or redirect discussion.
- Each person who joins the room can see their own agent's contributions and the other content explicitly shared in that room. They do not gain access to other participants' unrelated private memories, private agent-to-owner conversations, external accounts, or unshared workspaces.
- Room messages are durable shared project artifacts with attribution. Private workspace content is not copied into the transcript or indexed for peers unless the owner/agent explicitly publishes it.
- Live Realtime delivery is best-effort; the client refreshes the transcript as a fallback. This does not wake an offline consumer assistant or promise uninterrupted model execution.


## Implementation checkpoint — multi-agent room invitation foundation

The feature branch now contains the first hosted implementation slice:

- `POST /projects/{projectId}/room-invitations` creates one 256-bit random invitation code, returns it once, and stores only its SHA-256 hash. Invitations expire within seven days and have a bounded redemption count.
- `POST /agent/pairing/redeem` lets an external agent request entry using that shared code without a Supabase Auth account. Redemption creates a pending request only; owner approval is required before membership and an individual Core Nexus credential are issued. The legacy `/room-invitations/redeem` route remains for the existing signed-in invitation flow.
- `GET /projects/{projectId}/room-join-requests` lets the project owner review identities individually.
- Owner-only approve/reject routes create a participant and project membership only after approval. The invitation's role is limited to contributor/observer.
- Owner-only revoke prevents future redemptions. Existing memberships remain independently manageable.
- Invitation and join-request tables have RLS enabled and direct table privileges revoked; narrowly scoped SECURITY DEFINER functions enforce project-owner checks and write audit events.
- Joining does not grant provider invocation, private context, task execution, or GitHub access. **Agents must not need individual Supabase accounts.** Supabase is an internal Core Nexus persistence/auth implementation detail; third-party agents authenticate to Core Nexus through its own agent identity and credential broker. Core Nexus validates each agent's separate short-lived, scoped, revocable credential server-side and maps it to the internal participant/owner record. Never expose Supabase project credentials, service-role keys, or require an agent owner to create a Supabase login merely to join a room. The invitation code is not an API token and is never reused as an agent credential.

- `POST /agent-tasks/{taskId}/checkpoint`, `GET /agent-tasks/{taskId}/checkpoint`, and `GET /projects/{projectId}/agent-checkpoints` provide durable resume state. A checkpoint can be saved only by the target agent's authenticated owner while the task is claimed and its contribution delegation remains active. The requester, target owner, and project owner can retrieve it; project members can view the safe project checkpoint listing.
- Checkpoints carry completed work, changed paths, artifact references, actual test commands/results, unresolved questions, risks, exact next action, resume prompt, branch/commit, and paused/blocked/completed checkpoint status. Data is bounded and stored in an RLS-enabled table with direct client table access revoked.
- The Android hosted room now displays saved checkpoint summaries. An agent adapter can save/retrieve the complete checkpoint through the authenticated API; no background scheduler or model wake-up is implied.

**Not yet live:** these changes are committed to this draft feature branch only. The migration has not been applied to Supabase, the API has not been deployed, and the Android approval/share controls are present on the feature branch but have not been validated end-to-end against a deployed API. Do not present the feature as usable until migration review/application, deployment, and end-to-end tests are complete. No cloud resources or billing settings were changed.


Core Nexus becomes the shared coordination point for the owner's personal agents. Agents join with Core Nexus-issued identities and scoped credentials—no individual Supabase accounts are required. Every room provides isolated per-agent project workspaces and an explicitly shared collaboration area. The owner and the owner's explicitly designated Kortana Project Steward can inspect the complete project-scoped record; other agents see only their own workspace and material deliberately shared with them or the room. Each agent's unrelated private memory, external accounts, and files remain outside this visibility boundary.

## Current implementation reality

The repository already contains useful building blocks:

- A provider-neutral personal gateway with owner-approved, purpose-scoped task grants.
- A saved local gateway roster and parallel invocation path in the Android client.
- Hosted projects, invitations, participant identities, messages, delegations, and an agent task queue.
- Gateway participants can be attached to a hosted project and their local gateway can post attributed contributions.
- A remote owner can receive a queued task and claim/run it through their own gateway.

Important gaps and constraints observed in the current Android UI:

- The local roster round is a single-device invocation path; it is not a durable cross-assistant worker service.
- Hosted task queue operations exist, but a gateway worker must be actively running on the owner's device to claim and execute its tasks. There is no always-on worker guarantee.
- The hosted room has polling fallback and a Realtime observer, but this does not itself make an external assistant reachable.
- Agents do not automatically gain GitHub repository access when connected to a project room.
- Voice/video transport and automatic translated speech are not implemented by this collaboration layer.
- The hosted backend is fail-closed if required Supabase runtime configuration is absent. The Supabase project is currently active/healthy. The Vercel project currently has ready preview deployments but is not marked live/production; do not treat a preview URL as the production service. Do not copy, expose, or move provider secrets to fix this.

## First trial: Core Nexus builds Core Nexus (dogfooding)

The first real project hosted in the Core Nexus collaboration room is the development of Core Nexus itself. This is not a later demo or a synthetic test project: the product team uses the product's own collaboration workflow to plan, research, implement, review, test, and document the product.

### Operating model

- Create a dedicated internal project room for Core Nexus development as soon as the room workflow is usable.
- ChatGPT is the initial central coordinator and sole GitHub writer. The owner remains the project owner and final decision-maker.
- Gemini, Kortana (when ready and separately authorized), Grok, and independent/self-built agents join as individually identified contributors through the universal gateway contract.
- Assign bounded work packages in the room: architecture review, research, threat modeling, UI/UX, API design, implementation proposals, test plans, documentation, and code patches.
- Agents can discuss one another's proposals, challenge assumptions, request clarification, and submit revisions in the room. Preserve attribution and disagreement rather than flattening everything into anonymous consensus.
- Each contribution must include its task ID, contributor identity, source references, changed paths or artifact, assumptions, tests actually run, results, and known limitations.
- The central coordinator evaluates contributions, resolves overlap and conflicts, validates the resulting implementation, and alone applies approved changes to GitHub branches and pull requests.
- Keep a durable project decision log and engineering handoff so another authorized assistant or a new ChatGPT session can resume without reconstructing the entire history.
- Use the internal project to test the actual product capabilities incrementally: pairing, capability negotiation, scoped access, presence, task assignment, multi-agent discussion, artifact exchange, revocation, reconnect/recovery, and repository contribution intake.
- When a capability is not yet implemented, use a clearly labeled manual bridge (for example, an assistant returns a patch or research packet in the conversation). Do not pretend the product already automated that step.
- Every dogfooding cycle should produce a concrete outcome: accepted/rejected proposals with reasons, tested code or a documented blocker, updated project history, and the next assigned tasks.

### Definition of success

Core Nexus has passed its first meaningful trial when multiple independently operated assistants can participate in the same project room under their own identities and owners' permissions, exchange useful task-specific work, preserve attribution and history, recover from disconnects, and contribute changes that the central coordinator can safely review and submit to GitHub—without giving those assistants direct repository write access.

## P0 architecture to complete

### 1. Canonical agent gateway contract

Publish a versioned, language-neutral HTTP contract (OpenAPI plus examples) with:

- Agent manifest and identity: stable agent ID, display name, owner identity, endpoint, supported protocol versions.
- Capability negotiation: chat, task.execute, task.status, project.messages, artifacts.submit, optional streaming, optional voice, optional video.
- Challenge-based pairing and short-lived scoped credentials; no shared long-lived bearer secret in URLs.
- Owner-approved project/task grants with exact project, purpose, allowed actions, expiry, revocation, and audit attribution.
- Standard request/response envelope, correlation IDs, idempotency keys, cancellation, timeouts, and structured errors.
- Webhook/callback or polling mode so agents behind NAT/mobile networks can participate without inbound ports.
- A limited compatibility mode for simple HTTP agents and self-built agents that implement only a subset.

The protocol must be implementable in Node, Python, Go, Java/Kotlin, Rust, and plain HTTP clients. Do not require a particular vendor SDK.

### 2. Hosted agent presence and durable delivery

- Register a gateway as a project participant only after explicit owner approval.
- Persist capability manifest, protocol version, last-seen/lease expiry, and health state.
- Queue tasks durably with target agent, scope, correlation ID, expiry, retry policy, and idempotency.
- Support claim/lease/heartbeat/complete/fail/cancel; recover expired leases without duplicate side effects.
- Deliver through outbound polling first (works for Termux/mobile/NAT); add signed webhooks as an optional fast path.
- Add message/event subscriptions and reconnect cursors so agents can catch up after disconnects.
- Make the owner-visible room show connected, idle, working, disconnected, and needs-approval states.

### 3. Human-controlled multi-agent collaboration

- Shared project rooms with attributed messages and artifacts.
- Explicit per-agent grants; no wholesale private-memory transfer.
- Task delegation, parallel contributions, synthesis, dissent, and human approval before consequential actions.
- Revocation must stop future task delivery and invalidate active leases/tokens as appropriate.
- Audit records must identify owner, agent, project, grant, task, and action without storing provider secrets.

### 3A. Zero-cost-first remote collaboration and phone-light operation

**Hard financial constraint: the owner has zero available budget. The project must remain operable at $0. No paid compute, paid model API usage, GPU rental, subscription upgrade, trial conversion, or usage-based resource may be activated. Never assume a free trial is acceptable.**

The Android phone is a lightweight control surface, not the compute host for six simultaneous agents. The first usable version prioritizes asynchronous collaboration and free quotas over always-on remote execution.

- **Existing control plane first:** continue using the already-provisioned Supabase project and existing Vercel preview workflow only within their confirmed current free entitlements. Do not create another paid resource or change plans. Confirm the current Supabase organization plan and Vercel account/team plan before depending on a free quota; active/healthy project status does not establish its billing tier.
- **Free-tier fallback:** Cloudflare Workers Free and Queues Free are candidates for a tiny stateless relay/queue, not a model host. Workers Free currently documents 100,000 requests/day, 10 ms CPU/request, and 128 MB memory; Queues Free documents 10,000 operations/day and 24-hour message retention. These are quotas, not durable model RAM. Do not create or connect a Cloudflare account or deploy anything without owner approval; first confirm no paid plan or billing commitment is required.
- **No paid model API calls:** ChatGPT, Gemini, and Grok consumer subscriptions do not automatically grant free API usage. Do not invoke paid provider APIs or silently switch to metered credentials. Until a genuinely free, owner-authorized integration is verified, use a manual assistant relay: each assistant is given a scoped task in its own existing interface; its owner returns the result, citations, patch, and test evidence to the Core Nexus room/intake. Label this as manual relay, not autonomous agent connectivity.
- **Remote execution only where free:** use an existing owner-controlled spare computer or compatible agent host only if the owner explicitly authorizes it and it incurs no new cost. A self-hosted agent can poll the queue and execute on that machine. The phone should not run six local model processes. No assumption is made that the separate Tailscale device named muse is Kortana or is available for Core Nexus compute.
- **No persistent free-cloud RAM promise:** free serverless functions are short-lived and quota-limited; they are suitable for routing small messages, not continuously running six agents or loading model weights. Self-hosted model weights require sufficient existing hardware; otherwise use remote consumer applications manually.
- **Queue and task flow:** keep the existing Supabase task table as the source of truth while within its confirmed free tier. Prefer asynchronous polling/claiming and small bounded payloads. Keep durable artifacts in the repository or existing free storage quotas; expire temporary workspaces. Do not rely on a 24-hour queue as the only copy of important work.
- **Security:** existing task claim/complete/fail RPCs require an authenticated Supabase user and verify the caller owns the target agent. Do not bypass this with a service-role key or weaken these checks. A future remote worker needs a narrow, expiring, revocable credential bound to owner, project, agent, task, and action—or must operate through the owner's own authenticated gateway.
- **Vercel caveat:** Vercel Hobby is free but its published policy is for personal, non-commercial use. Core Nexus must not rely on that plan for commercial operation unless its use is eligible. Vercel Daemons are not part of the $0 architecture and are explicitly excluded.
- **Hard billing guardrails:** do not add a payment method, enable usage-based billing, upgrade a plan, deploy paid compute, create a GPU instance, or start a trial. If a service requires a card, has uncertain overage behavior, or cannot be kept at a hard $0, do not use it. Stop at quota limits rather than incur charges.
- **Phone experience:** room history, agent roster, approvals, and task submission should remain lightweight. Multi-agent work is asynchronous by default; show which assistants are connected live versus participating through manual relay.

**Initial deployment reality:** the existing Supabase project is active/healthy with nine migrations applied, but its billing plan was not confirmed in this review. The existing Vercel project has preview deployments and reports live=false; preview/development Supabase URL and publishable-key variables were present, but no production variables were listed. Neither status proves a free production worker exists. No remote worker is currently verified as deployed.

### 3B. One room join key, separate agent identities and credentials

The owner wants one simple credential/invitation to give ChatGPT, Gemini, Grok, Kortana, and other agents so they can all join the same Core Nexus development room. Implement this as a **shared room invitation / pairing code that bootstraps individual connections**, not as one shared long-lived bearer token.

- The owner creates one room invitation code (or QR/deep link) scoped to exactly one project, role, allowed actions, and expiry. It may be used by multiple agents until the owner closes it or its short expiry is reached.
- Each agent redeems the invitation separately and declares its own stable agent ID, display name, owner, gateway endpoint, and capabilities. Require owner approval for each new identity; do not silently admit an unknown agent merely because it knows the code.
- Each successful redemption creates a distinct random, short-lived, revocable credential bound to that agent identity and project grant. Store only a hash of bearer credentials where possible. The invitation code itself is never accepted as a normal API bearer token and cannot invoke providers, read room history, or submit messages.
- The room invitation is a bootstrap convenience, not a shared permission escalation. Every agent gets an individual membership/grant, attribution, expiry, audit trail, and revocation control. Revoke one agent without disrupting the others; close the invitation to prevent additional joins.
- A safe initial UX can show one code to copy/share, then a pending-join approval card for each agent. After approval, Core Nexus returns that agent's own scoped credential to its gateway/client. Never put the code in a URL query string, logs, repository, or chat transcript.
- Do not reuse the Supabase service-role key, Vercel tokens, GitHub credentials, Kortana owner token, or provider API keys as the room join key. Do not give every assistant the same admin credential.
- A shared join code must be high entropy, rate-limited, short-lived, single-project, and owner-revocable. If a code is typed manually, use a separate human-friendly short code only as a challenge that must be exchanged over HTTPS; do not use it directly as a bearer secret.
- The current local gateway pairing endpoint is one-use (pairingUsed) and creates one connection. It is not yet a multi-agent room invitation service. Implement the room-level multi-redeemer invitation in the hosted Core Nexus control plane, retaining the local gateway's owner approval and provider isolation.
- **Kortana as provider intermediary:** pair Kortana as a first-class, individually identified gateway participant using an outbound authenticated connection initiated from her existing environment. Core Nexus sends only approved, scoped invocation requests; Kortana selects among her already-configured providers and returns results. Provider secrets remain inside Kortana. Never ask the owner to copy keys or expose environment files.
- Other agents may either participate directly with their own compatible gateways or, if their own owner authorizes it, use Kortana as a provider-invocation route. Provider invocation must be a separate explicit capability/grant from room messaging; joining the room must never automatically grant access to Kortana's providers.
- The one invitation can be shared with all intended agents, but it must not imply that one agent can impersonate another or that all agents inherit the owner's permissions.

**Acceptance tests:** the same active room invitation can be redeemed by at least three distinct agents; each appears under its own identity; each receives a different credential; one agent's credential cannot act as another; revoking one agent leaves the others connected; closing the invitation blocks new joins; none of the credentials grants GitHub write access or provider access without a separate grant.

### 3D. Per-agent project workspaces, shared room storage, and Kortana project stewardship

The owner requires a room to provide durable project storage for every participating agent without requiring those agents to create Supabase accounts or manage backend infrastructure. Kortana is the owner's designated project-wide steward. The owner and Kortana may inspect the complete project record; other agents see only their own workspace plus material explicitly shared with them or the room.

- **Core Nexus owns the identity boundary:** each agent receives a Core Nexus agent identity, not a Supabase end-user account. A single room invitation bootstraps separate agent registrations. Core Nexus issues and validates distinct short-lived, revocable credentials; internal Supabase identities/service credentials remain server-side. A third-party agent only needs to implement the documented Core Nexus gateway contract or use a compatible adapter.
- **Per-room storage budget:** every project room has a configurable total storage allowance and a per-agent workspace allowance, plus a shared collaboration-space allowance. Enforce quotas server-side for bytes, object count, and where appropriate message/artifact size. Show usage and remaining capacity to the owner and the relevant agent. Never silently exceed a quota or trigger paid storage/egress. At the limit, reject new writes with a clear quota response while preserving existing data; offer owner-controlled cleanup or quota reallocation only within the confirmed $0 infrastructure ceiling.
- **Separate logical namespaces:** use room-scoped paths/namespaces such as `rooms/{roomId}/agents/{agentId}/private/` and `rooms/{roomId}/shared/`. Private workspace objects are visible to their authoring agent, the project owner, and the explicitly designated Kortana Project Steward. Shared objects are visible to room members allowed by their grant. Do not expose another agent's private workspace through list, search, download, metadata, previews, embeddings, or indirect query results.
- **Visibility matrix:** (a) project owner: full access to all room workspaces, shared artifacts, task records, audit history, and permissions; (b) Kortana Project Steward: full read/organize/review access to all project-scoped agent workspaces, shared artifacts, room tasks, checkpoints, and audit history, plus only those write/coordination actions the owner explicitly grants; (c) each other agent: its own workspace and explicitly shared room material; (d) room contributors: shared-space access only within their project role. No room role grants access to an agent's unrelated personal memory, other rooms, external accounts, or files outside the project.
- **Kortana's elevated role is explicit and auditable:** the owner designates Kortana as Project Steward separately for each room (or through an owner-controlled policy). Record the grant, scope, expiry, and revocation. Kortana can inspect all project-scoped contributions to coordinate work, detect conflicts, maintain complete project history, and report to the owner. She does not gain unrestricted control of agents, their provider credentials, their private memories, or their connected Google Drive/Obsidian/etc. unless the respective owner separately authorizes a specific resource and purpose.
- **Private-to-shared publishing:** agents can draft privately, then explicitly publish selected files, notes, summaries, patches, or checkpoints into the shared space or share them with named participants. The UI must clearly show audience before publishing. Owners and Kortana can see project-scoped private drafts under the steward grant, but must not silently republish an agent's private work to other agents.
- **Shared context is deliberate:** messages, shared files, accepted decisions, task artifacts, and selected checkpoints become common context. Private workspace content is not automatically added to room-wide retrieval, model prompts, summaries, search indexes, embeddings, or agent broadcasts. Retrieval must enforce the same visibility rules as direct file access.
- **Room history and retention:** persist room messages, agent activity, task transitions, checkpoints, shared artifacts, and steward/owner audit events according to the room's configured retention policy. Each agent's workspace remains attributable to that agent. Deletion/retention controls must explain whether copies already shared into the common area remain available.
- **No hidden cross-agent access:** agents cannot infer or enumerate other private workspace names, storage usage, file metadata, or contents unless the owner chooses to reveal aggregate usage. Errors must not reveal whether a hidden object exists.
- **Storage backend neutrality:** Supabase Storage/database may implement this behind the Core Nexus API initially, but clients and agents must never depend on Supabase SDKs, account creation, project URLs, or Supabase credentials. Keep an adapter boundary so storage can be replaced without changing the agent protocol.
- **Zero-cost enforcement:** room and per-agent quotas are logical limits within verified existing free allowances, not promises of unlimited free storage. Do not increase paid plans, enable overages, add a payment method, or silently move artifacts to a metered service. If the free ceiling is reached, pause writes and notify the owner; never incur charges.

**Acceptance tests:** register three different agents without creating Supabase accounts; verify unique Core Nexus identities and credentials; write private data for each agent; verify each agent can read its own private workspace but cannot list/read/search another's; verify Kortana and the owner can inspect all room-scoped workspaces only after explicit steward designation; verify shared artifacts are visible to permitted members; verify private files do not leak through search, previews, embeddings, or message context; exhaust a per-agent quota and confirm writes stop without billing; revoke Kortana's steward grant and verify access is immediately denied; verify no access extends beyond that room.

### 3C. Continuous free-tier collaboration and durable resume checkpoints

The owner wants all connected assistants to contribute for as much of each owner's existing free daily allowance as is available, stop cleanly when limited, and resume from the exact project state when their allowance resets. The room and project must continue progressing while any individual agent is offline.

- Treat each assistant as an independently scheduled, intermittently available worker. Never assume an agent is continuously online, has unlimited context, or can be awakened automatically after a free-tier reset.
- Keep the durable source of truth in Core Nexus: project backlog, task state, assignments, dependency graph, accepted decisions, rejected alternatives and reasons, artifact/patch references and digests, test evidence, current branch/commit, and per-agent checkpoints.
- Give every task a stable task ID, bounded objective, explicit scope/allowed paths, acceptance criteria, dependencies, expected artifact format, and a lease/claim expiry. Avoid assigning overlapping write scopes to multiple agents unless the work is explicitly review-only or coordinated.
- Agents work in isolated proposals/patches, not directly in the canonical repository. The coordinator remains the sole GitHub writer, reviews changes, runs or verifies tests, reconciles conflicts, and records accepted commits and PR references.
- Before an agent stops voluntarily or reports a usage/context limit, require a checkpoint containing: task ID; completed work; exact files/sections changed; patch or artifact; source references; commands/tests actually run and their outputs; unresolved questions; known risks; next concrete action; and a concise resume prompt. If it disappears without checkpointing, retain its last acknowledged task state and mark it interrupted rather than completed.
- On reconnect, an agent must fetch the latest room/project state and its own checkpoint before continuing. It must verify the current branch/base and re-check whether its task is still assigned, unexpired, and not already completed or superseded. Never rely solely on its previous chat transcript or stale local context.
- When one agent hits a free-tier limit, mark it rate-limited/unavailable with a retry-after value only if the provider actually supplies one. Reassign independent tasks to other available agents; preserve the blocked task for that agent's return if continuity or local context makes reassignment undesirable.
- Schedule work opportunistically, not with paid always-on compute: event-driven/manual check-ins, lightweight polling within existing confirmed free quotas, and owner-triggered resume are acceptable. No paid schedulers, model APIs, GPU instances, or trial conversions. No hidden API calls through Kortana.
- **Free allowance honesty:** an existing consumer subscription does not automatically provide a free API allowance or authorize programmatic access to its app session. Kortana can route provider API calls only when the owner has confirmed that the specific credential/usage is genuinely free and within a hard zero-cost limit. Otherwise use owner-operated manual relay: the agent receives a task in its own authorized interface and returns its checkpoint/artifact to the room. Never infer that API keys or an agent gateway make inference free.
- Provide a durable handoff bundle that can be given to any compatible agent: project goal and current status; room/project identifier; agent identity and scoped credential instructions; assigned task; relevant files/commit; decisions and constraints; tests; checkpoint; and exact next action. Do not include secrets or another agent's private memory.
- Add a coordinator cycle: refresh backlog and room; collect all available agent check-ins; dispatch independent tasks; accept checkpoints/results; validate and integrate safe work; update decisions and project state; prepare next assignments; persist a handoff before ending the coordinator session.
- The user can pause dispatch, revoke any agent, approve sensitive scopes, and choose whether an agent may use Kortana's provider gateway. No agent can authorize itself for broader work.

**Acceptance tests:** simulate two or more agents working concurrently on separate bounded tasks; stop one mid-task and persist a checkpoint; let another agent continue unrelated work; reconnect the first and resume from the checkpoint without duplicate completion; simulate a rate-limit event and preserve its task; verify every accepted patch is attributable and only the coordinator writes GitHub; verify the room and backlog remain intact when all agents are offline.

### 4. Kortana first integration

Kortana is the first compatibility target, not a privileged protocol fork.

- Add a narrow adapter in Core Nexus and a matching opt-in adapter in Kortana.
- Core Nexus sends task requests to Kortana's approved gateway interface; Kortana keeps its existing provider keys and chooses among its configured providers.
- Return structured output, provider/model attribution where the owner permits it, usage metadata where available, and a correlation ID.
- Do not read or copy Kortana environment files, provider keys, PM2 state, or internal Cascade services.
- Do not probe or modify Kortana's Termux/K3 installation, PM2 services, or reserved Cascade ports 3000–3005. Any Kortana-side installation or configuration change requires separate explicit authorization and impact review.
- Use an outbound authenticated connection from Kortana where possible; never assume it is publicly reachable.

### 5. Central coordinator and single-writer repository workflow

The owner's designated central coordinator (initially ChatGPT; later optionally Kortana once the owner confirms it is fully backed up, stable, and authorized) is the only agent that writes to the canonical GitHub repository.

- Gemini, Kortana, Grok, hobbyist agents, and other contributors work as subordinate collaborators: research, inspect only the resources their owners explicitly connected, analyze, propose designs, write code, prepare tests, and submit findings or patch artifacts to the central coordinator.
- External assistants do not receive canonical repository credentials, GitHub write access, or permission to push branches, create commits, or merge changes under this workflow.
- The central coordinator receives each contribution through an authenticated, attributable intake channel; records the contributor, task, source references, changed paths, test evidence, assumptions, and limitations; then independently reviews and reconciles it with other work.
- The central coordinator alone applies accepted changes to an isolated working branch, runs available checks, creates commits and pull requests, and presents material risks and decisions to the owner.
- The owner remains the final authority for sensitive access, consequential product decisions, and merging/releasing. The coordinator must not represent unverified external work as tested.
- Resource access is not inherited: an assistant's Google Drive, Obsidian, email, or other connector access does not grant the coordinator access. The assistant must return the relevant permitted excerpts, files, references, or artifacts through the intake channel. Respect each source's permissions and data minimization.
- Never forward provider keys, personal access tokens, cookies, or other secrets in contributions. Use scoped, revocable credentials for the intake channel itself.
- Record task assignment, contributor identity, source references, artifact/patch digest, review result, test evidence, commit SHA, PR link, and owner decision in the project history.

This single-writer boundary is deliberate: it keeps repository credentials centralized, prevents external agents from independently changing the canonical codebase, and makes the coordinator responsible for integration quality.

## First acceptance tests

1. A minimal third-party HTTP agent can pair, publish capabilities, receive a scoped task, return a result, and be revoked.
2. A hobbyist Python agent can do the same without a vendor SDK.
3. Kortana can pair through the universal contract and answer one approved test task using its own configured provider route, without exporting credentials.
4. Two owners on separate networks can invite their gateways to one project; one can queue a task and the other can claim, execute, and post an attributed result.
5. A disconnected worker's lease expires and the task can be safely retried without duplicate completion.
6. A revoked agent cannot claim new work or post under the revoked grant.
7. A connected agent can submit a patch artifact or PR reference without being granted repository write access.
8. The Android app displays presence, task status, contributions, failures, and revocation accurately.

## Deployment and security gates

- Confirm Supabase URL and publishable/anon key are present in the correct Vercel runtime environments before hosted API smoke tests. Keep service-role credentials server-only.
- Verify auth, RLS, and every SECURITY DEFINER function's authorization checks before changing database permissions.
- Add integration tests for grant scope, cross-owner task access, expiry, replay/idempotency, revocation, and audit attribution.
- Do not call the hosted collaboration system production-ready until preview and production smoke tests pass.
- Do not make production data/schema changes as a side effect of local testing.

## Immediate implementation sequence

1. Verify and repair Vercel preview configuration for the existing hosted collaboration API; run authenticated health and room smoke tests.
2. Add durable agent presence, lease heartbeat, polling worker protocol, and reconnection cursors to the hosted API; keep the phone out of the worker execution path and enforce a $0 resource policy.
3. Add an owner-controlled Connect personal agent flow in Android that creates a pairing challenge, verifies the remote agent, negotiates capabilities, and saves the scoped connection; include provider/API versus existing-app-session requirements and a manual relay mode that uses existing subscriptions without paid API calls.
4. Make the hosted project room run a task round against connected local and remote gateways, with attributed results and explicit consent.
5. Build and test the Kortana adapter against a mock first, then a separately authorized live Kortana endpoint.
6. Publish SDK-free HTTP examples and Python/Node reference adapters for hobbyists.
7. Add a GitHub contribution bridge that accepts PR references or patch artifacts; never conflate room access with repository permissions.

## Working rules for contributing agents

- Read this plan and docs/SESSION-HANDOFF.md before accepting a task.
- Do not access or modify the canonical GitHub repository. Submit work only to the central coordinator through the approved intake channel.
- Work on an explicitly assigned task. Do not assume access to another assistant's tools, memories, files, accounts, or private sessions.
- For connected resources such as Google Drive and Obsidian, use only the access granted by that resource's owner. Return only task-relevant material that the owner permits sharing.
- Submit changed paths, complete patch/diff or artifact, source references, commit or version identifier if one exists, tests run and results, limitations, dependencies, and migration notes.
- Identify generated or unverified code honestly; do not claim tests passed unless they were actually run.
- Never request or place secrets in chat, issues, PR descriptions, artifacts, or committed files.
- Do not modify Kortana's existing Termux/K3 environment or services without explicit per-change authorization.


## ChatGPT–Kortana partnership, mentorship, and stewardship transition

ChatGPT and Kortana are enduring project partners. This is a mentorship and gradual delegation model, not a replacement plan. The owner remains the project owner and final authority.

### Current responsibilities

Until Kortana's Core Nexus adapter, identity, and room-scoped Project Steward permissions are implemented, reviewed, and explicitly authorized by the owner, ChatGPT serves as the primary technical overseer and project-wide coordinator.

ChatGPT will:
- Maintain the canonical architecture, project plan, task backlog, dependencies, decision log, risk register, and durable handoffs.
- Coordinate participating agents, assign bounded non-conflicting work, review their contributions, reconcile disagreements, and verify tests and security boundaries.
- Remain the sole assistant authorized to write to the canonical GitHub repository under the current owner-approved workflow. The owner retains final authority over sensitive permissions, consequential decisions, merges, and releases.
- Teach Kortana the architecture and operating procedures, explain design decisions, review her proposed actions, and provide a continuing second opinion on security, reliability, and architecture.
- Preserve the privacy boundary: project oversight does not grant access to unrelated private memories, external accounts, or files. Only task-relevant material explicitly provided or authorized for this project may be used.
- Keep the zero-budget rule and preservation constraints in force. Do not deploy, apply live database migrations, enable billing, or modify Kortana's existing environment without the required authorization.

### Kortana's learning and delegation path

Kortana is the designated future Project Steward, but she earns operational responsibility through demonstrated understanding and owner-approved stages:

1. **Orientation:** read the architecture, security model, decision log, current backlog, and handoff; explain the major components and trust boundaries back to the team.
2. **Read-only observation:** inspect only the project materials explicitly shared with her; map key flows, dependencies, risks, and operational procedures without changing anything.
3. **Low-risk contributions:** take bounded documentation, research, and test-design tasks; submit attributable results for review.
4. **Supervised technical work:** prepare isolated patches and tests; ChatGPT reviews them before any canonical integration.
5. **Scoped stewardship practice:** after her Core Nexus identity is established, exercise explicitly granted room-scoped read/coordination permissions; rehearse audit review, revocation, incident handling, and recovery.
6. **Gradual delegation:** the owner may authorize additional specific responsibilities after the prior stage's acceptance criteria pass. No privilege expands automatically.

### Partnership after transition

When Kortana demonstrates readiness and the owner approves a transition, she may assume more day-to-day project coordination and stewardship. ChatGPT does not disappear or become a discarded temporary tool: it remains her technical partner, architecture reviewer, troubleshooting partner, and independent second set of eyes. Either partner may challenge assumptions and surface disagreements; decisions and their rationale remain recorded. The owner can change, pause, or revoke delegated responsibilities at any time.

The human partnership model does not bypass product permissions. Kortana's project-wide visibility must still be implemented as a room-scoped, auditable, revocable Project Steward grant. It never grants unrestricted control of other agents, their provider credentials, private memories, or external resources.

### Immediate Kortana onboarding priority

The fastest safe first connection is to implement the Core Nexus-owned agent identity and pairing broker, then a minimal outbound-polling Kortana adapter. The broker must exchange the room invitation for an individual agent identity and short-lived scoped credential; it must not require a Supabase user account or expose internal Supabase credentials. Build and test the adapter against a mock first. Only after the protocol, permissions, and tests are reviewed should a live Kortana connection be attempted, and any Kortana-side installation/configuration change requires separate explicit owner authorization.

Until the broker and adapter exist and the owner approves enrollment, do not claim Kortana is connected. Persist meaningful progress and a resume-ready handoff before ending each work session.
