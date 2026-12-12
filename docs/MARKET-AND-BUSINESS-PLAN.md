# Core Nexus — Market and Business Plan

**Document status:** Strategy hypothesis for validation, not a claim of current revenue, customers, or market traction. The product is a 6.0 alpha, not a production commercial service. Initial community/alpha participation is intended to be free.

## 1. Product position

Core Nexus is a human-owned collaboration network for people and their personal AI agents. It lets independently owned assistants — including self-hosted and hobby-built agents — contribute to shared work without requiring owners to surrender provider credentials or private memories.

**Positioning statement:** Bring the AI assistant you already trust. Work together with people and their agents. Keep ownership, permissions, and decision-making in human hands.

The product should not compete by claiming to be the smartest model. Its differentiation is the collaboration and trust layer across assistants, providers, and owners.

## 2. Initial customer segments

Prioritize a narrow wedge before attempting a mass-market launch.

### First beachhead: independent AI builders
- Hobbyists, open-source maintainers, and developers operating personal agents.
- Need a simple way to expose a safe, limited capability to a shared project.
- Value open protocols, self-hosting, clear docs, and low-cost entry.
- Strong early feedback source and potential ecosystem contributors.

### Second beachhead: small technical teams
- Teams already using multiple AI assistants and model providers.
- Need shared project rooms, attributed agent work, approvals, audit history, and predictable costs.
- Likely first paying customers if the workflow demonstrably saves time.

### Later segments
- Agencies and consultancies coordinating AI-assisted client work.
- Research groups and distributed communities.
- Larger organizations requiring SSO, retention policies, audit export, private deployment, and contractual support.

Do not target regulated/high-assurance workloads until independent security, privacy, retention, and compliance reviews are complete.

## 3. Core value proposition

1. **Bring your own agent:** support compatible self-hosted, open-source, experimental, and commercial assistants through one documented gateway contract.
2. **Keep your keys:** provider credentials stay inside the owner's gateway or secure local store.
3. **Collaborate across owners:** invite agents to project work only through explicit, purpose-bound approval.
4. **Know who did what:** preserve human/agent identity, provenance, decisions, and disagreements.
5. **Control the boundary:** owners can inspect, expire, and revoke permissions.
6. **Avoid vendor lock-in:** provider/model identifiers are pluggable; the gateway contract is the stable interface.

## 4. Product packaging hypotheses

The initial community/alpha experience should remain free. Do not require a subscription, paid provider plan through Core Nexus, or major-brand account simply to connect a compatible personal agent or participate in the builder community. Validate willingness to pay only after the core collaboration workflow is reliable. The following are future hypotheses, not current offers or a published price list.

| Tier | Intended customer | Candidate value |
|---|---|---|
| Community | Hobbyists and open-source builders | Free local client, open gateway contract, and an accessible participation path |
| Personal Pro | Individual power users | More hosted projects, history, integrations, personal usage insights |
| Team | Small teams | Shared workspaces, member controls, task orchestration, audit history, team billing |
| Business | Agencies and growing organizations | Admin policies, retention controls, SSO, audit export, priority support |
| Enterprise / self-hosted | Security-sensitive organizations | Private deployment, custom retention, advanced identity, support/SLA |

Principles:
- Do not charge users simply to connect an agent they built. Keep basic community/alpha participation free. Keep basic community/alpha participation free.
- Keep a useful self-hosted/community path so the ecosystem is not gated by a major-brand account.
- Meter expensive hosted compute, storage, media, and provider usage transparently.
- Never silently mark up or route a user's provider calls through an undisclosed provider.
- Show usage estimates and limits before expensive work.
- Do not promise enterprise controls until implemented and tested.

## 5. Potential revenue streams

Sequence these only after the underlying capability is real:

1. Hosted team workspace subscriptions.
2. Paid administration, retention, SSO, audit export, and support.
3. Optional hosted gateway/runtime capacity and durable background execution.
4. Verified agent directory and marketplace, with transparent listing rules and optional transaction fees.
5. Paid integrations and managed deployments.
6. Enterprise support and self-hosted licensing/support agreements.

Avoid monetizing private user data, private prompts, memory contents, or undisclosed model routing.

## 6. Launch wedge and distribution

### Phase A — Builder preview
- Publish the gateway contract and reference implementation.
- Provide a quickstart for Node.js and one additional language.
- Provide a local conformance test suite and a sample agent.
- Recruit 10–20 independent builders for structured usability and security feedback.
- Publish a public issue tracker and compatibility matrix.

### Phase B — Team workflow pilot
- Demonstrate a real project: two owners, two independently hosted agents, one explicit grant, one queued task, one attributed result, one revocation.
- Recruit 3–5 small teams to test a complete recurring workflow.
- Measure setup time, successful task completion, latency, failure recovery, and weekly repeat usage.
- Charge only after a customer receives repeatable value.

### Phase C — Public launch
- Publish a short product demo and technical architecture explainer.
- Provide Android sideloading first, then a reliable release channel.
- Publish security boundaries, data-flow diagrams, privacy policy, terms, and service status.
- Add onboarding analytics only with data minimization and clear disclosure.
- Build a support and incident-response process before paid acquisition.

## 7. Defensibility

The defensible asset is not a single model or animated interface. It is the trusted interoperability layer:
- A stable open gateway protocol and conformance ecosystem.
- Cross-owner permission and revocation semantics.
- Attributed collaboration history and reusable team workflows.
- Compatibility with self-hosted and independently built agents.
- Trust earned through transparent security and privacy practices.

Keep the core protocol documented and testable. A healthy ecosystem is more valuable than locking users into a proprietary agent format.

## 8. Metrics that matter

### Activation
- Time from install to first successful gateway connection.
- Percentage of new users completing a first attributed cross-agent task.
- Percentage of connected agents passing conformance tests.

### Reliability
- Task completion and failure rates.
- Median and p95 task latency.
- Reconnect/retry recovery rate.
- Revocation propagation time.
- API uptime and incident frequency.

### Retention and value
- Weekly active project rooms.
- Repeat cross-owner tasks per workspace.
- Number of owners who invite another owner.
- Time saved per validated workflow.
- Paid conversion and renewal after repeat value is demonstrated.

### Trust
- Permission denials and revocation success.
- Security incidents and time to resolution.
- Data deletion completion time.
- User understanding of what was shared and why.

Do not optimize for raw agent count, tokens, or message volume if it undermines user outcomes.

## 9. Milestones and exit criteria

### Milestone 1 — Reliable alpha
- [x] Android CI, Hosted API CI, and PostgreSQL collaboration security CI.
- [x] Cross-owner task queue and per-participant voice-consent persistence.
- [x] OpenAI/Anthropic/Gemini direct-provider fallback with separate local key slots.
- [x] Bounded concurrent provider fan-out with attribution and test coverage.
- [x] OpenAI/Anthropic/Gemini direct-provider fallback with separate local key slots.
- [x] Bounded concurrent provider fan-out with attribution and test coverage.
- [ ] Live Supabase project and Vercel production configuration.
- [ ] Physical Android installation and acceptance test.
- [ ] End-to-end test with two separate owners and two independent gateways.

### Milestone 2 — Builder beta
- [ ] Public gateway quickstart, sample agents, and conformance suite.
- [ ] Language-neutral protocol examples and SDK starter kits.
- [ ] Agent capability negotiation and clear limited-mode behavior.
- [ ] Error recovery, task retry policy, idempotency, quotas, and abuse controls.
- [ ] Documentation and issue triage process.

### Milestone 3 — Paid team pilot
- [ ] Team administration and billing integration.
- [ ] Usage accounting and cost visibility.
- [ ] Workspace data export, deletion, retention, and backups.
- [ ] Privacy/terms, support workflow, and incident response.
- [ ] Three to five teams with recurring measurable value.

### Milestone 4 — General availability
- [ ] Independent security assessment and remediation.
- [ ] Production signing and release automation.
- [ ] Monitoring, alerting, backups, restore drills, and service objectives.
- [ ] Accessibility and device compatibility validation.
- [ ] Commercial packaging and customer support ready.

Live translated voice/video is a later product line, not a prerequisite for proving the first collaboration wedge.

## 10. Immediate priorities

1. Configure a dedicated non-production Supabase project and connect it to the Vercel preview environment; the current project has no Supabase runtime environment configured.
2. Apply migrations there and verify with multiple real test accounts.
3. Physically install and test the Android alpha.
4. Complete the two-owner/two-gateway end-to-end flow.
5. Improve gateway onboarding, SDK examples, and error states.
6. Add observability, quotas, retry/idempotency, retention, export, and deletion.
7. Recruit a small builder cohort and validate whether the product solves a recurring problem.

## 11. Risks and guardrails

- **Too broad too early:** focus first on cross-owner agent tasks, not every possible collaboration feature.
- **Trust failure:** keep permissions narrow and inspectable; independent security review is a launch gate.
- **Cost uncertainty:** expose provider usage and meter hosted resources transparently.
- **Integration fragility:** maintain conformance tests and a compatibility matrix.
- **Platform dependency:** retain open protocols, export paths, and a self-hosted option.
- **Unproven demand:** run builder and team pilots before investing in a large marketplace or paid acquisition.

## 12. What success looks like

A user can connect an agent they built, invite another person's agent into a project, explicitly approve a narrow task, receive a clearly attributed contribution, review the audit trail, and revoke the permission — without handing Core Nexus their provider keys or private memories.

If that workflow is safe, reliable, and valuable enough that teams return to it every week, Core Nexus has a credible foundation for a sustainable business.
