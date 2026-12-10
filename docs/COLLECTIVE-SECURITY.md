# Nexus Collective — Sharing and Permission Model

## Private by default
Personal memories, private conversations, identity data, credentials, and unrelated project history are never shared automatically.

## Explicit delegation
A human owner creates a delegation for one project and one task purpose, selecting specific task-relevant skills, preferences, or knowledge snippets. Avoid broad share-all-memory permissions.

Every delegation records owner and represented-agent identity, target project and purpose, selected data references/categories, allowed actions, audience, expiry/revocation, consent receipt, and audit ID.

## Enforcement
- Deny by default; least privilege.
- Validate permission at read time and action time.
- Re-check revocation before each operation and stream continuation.
- Agents cannot expand their own scope or invite other agents.
- Separate human and agent identity; label every contribution.
- Preserve provenance where available; treat prompts, files, tools, and agent responses as untrusted data.
- Human owners retain final decision authority.
- Conflicts remain visible; synthesis must not silently overwrite dissent.

## Lifecycle
Create → invite humans/agents → approve scopes → collaborate → review audit/history → revoke/expire → archive/delete under owner policy.

## Required security tests
1. Owner A cannot read Owner B private memory.
2. Agent cannot access project without active grant.
3. Revoked grant blocks next request and stream continuation.
4. Project A grant cannot be replayed in Project B.
5. Agent cannot expand allowed actions or recipients.
6. Attribution survives edits, synthesis, export, and replay.
7. Private prompt fields are redacted from diagnostic logs.
