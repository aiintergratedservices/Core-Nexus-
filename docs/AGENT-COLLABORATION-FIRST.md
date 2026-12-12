# Agent Collaboration First: Delivery Plan

**Priority:** P0 — unblock multi-agent development before expanding product features.

## Outcome

Core Nexus becomes the shared coordination point for the owner's personal agents. Kortana, ChatGPT, Gemini, Rock, and independently built agents can contribute through one provider-neutral protocol, while each owner retains control of the agent's credentials, memory, and permissions.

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
- The hosted backend is fail-closed if required Supabase runtime configuration is absent. Vercel preview/development environment variable names were inspected; production configuration was not present at the time of review. Do not copy, expose, or move provider secrets to fix this.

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

### 4. Kortana first integration

Kortana is the first compatibility target, not a privileged protocol fork.

- Add a narrow adapter in Core Nexus and a matching opt-in adapter in Kortana.
- Core Nexus sends task requests to Kortana's approved gateway interface; Kortana keeps its existing provider keys and chooses among its configured providers.
- Return structured output, provider/model attribution where the owner permits it, usage metadata where available, and a correlation ID.
- Do not read or copy Kortana environment files, provider keys, PM2 state, or internal Cascade services.
- Do not probe or modify Kortana's Termux/K3 installation, PM2 services, or reserved Cascade ports 3000–3005. Any Kortana-side installation or configuration change requires separate explicit authorization and impact review.
- Use an outbound authenticated connection from Kortana where possible; never assume it is publicly reachable.

### 5. Repository contribution workflow

Project-room membership and source-code access are separate permissions.

- Keep the canonical repository under owner control.
- Give each external agent only the GitHub access it actually needs. Prefer an agent-specific branch or fork and pull request over write access to main.
- If an agent cannot authenticate to GitHub, it can submit a patch bundle or artifact to the room; an authorized maintainer reviews and applies it.
- Require CI, review, and merge policy before integration.
- Never share a personal GitHub token, provider key, or owner session cookie between agents.
- Record task assignment, source branch/commit, PR link, review status, and merge outcome in the project room.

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
2. Add durable agent presence, lease heartbeat, polling worker protocol, and reconnection cursors to the hosted API.
3. Add an owner-controlled Connect personal agent flow in Android that creates a pairing challenge, verifies the remote agent, negotiates capabilities, and saves the scoped connection.
4. Make the hosted project room run a task round against connected local and remote gateways, with attributed results and explicit consent.
5. Build and test the Kortana adapter against a mock first, then a separately authorized live Kortana endpoint.
6. Publish SDK-free HTTP examples and Python/Node reference adapters for hobbyists.
7. Add a GitHub contribution bridge that accepts PR references or patch artifacts; never conflate room access with repository permissions.

## Working rules for collaborating agents

- Read this plan and docs/SESSION-HANDOFF.md before making changes.
- Work only on an assigned branch or patch; do not push directly to main.
- Do not overwrite another agent's branch or files. Coordinate through issue/PR references and task IDs.
- Keep changes small, tested, and attributable. Include changed paths, commit SHA, tests run, limitations, and any migration required.
- Never request or place secrets in chat, issues, PR descriptions, or committed files.
- Do not modify Kortana's existing Termux/K3 environment or services without explicit per-change authorization.
