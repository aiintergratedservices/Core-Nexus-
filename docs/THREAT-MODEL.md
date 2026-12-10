# Core Nexus 6.0 Threat Model

## Assets
Owner identity, project content, selected delegated context, gateway bearer tokens, provider credentials held by external assistants, voice/video media, consent receipts, audit records, and build/signing credentials.

## Trust boundaries
1. Android client ↔ Nexus API.
2. Nexus API ↔ database/object/media storage.
3. Nexus ↔ external personal-agent gateway.
4. Nexus ↔ provider APIs.
5. Room participants ↔ shared project content.
6. CI workflow ↔ source repository and release artifacts.

## Threats and required mitigations
- Cross-tenant/project data access: enforce ownership and membership in server-side queries; database row-level security where appropriate; negative isolation tests.
- Overbroad delegation: deny by default; explicit data references/actions/project/purpose/expiry; re-check on every read and operation.
- Revocation race: check grant state on every request and stream continuation; invalidate cached grants.
- Gateway SSRF: allow HTTPS only; block loopback, link-local, private, multicast, metadata endpoints and DNS rebinding; validate resolved IP at connect time; redirect restrictions and egress policy.
- Token theft/replay: short-lived audience-bound tokens, nonce/request ID, timestamp, rotation, revocation, secure Android storage, no URL tokens.
- Prompt injection/tool abuse: treat model output and imported content as untrusted; no tool execution based solely on model text; explicit user confirmation for consequential actions.
- Secret leakage: redact logs/crash reports; no provider keys in prompts, database, analytics, or source; secrets stay at gateway.
- Voice misuse: independent per-speaker consent for transcription/translation/synthesis/dubbing; visible capture indicators; revoke at runtime.
- Supply-chain compromise: pinned actions/dependencies, dependency review, least-privilege CI permissions, secret scanning, signed release provenance.
- Denial of service/cost abuse: per-owner quotas, bounded concurrency/time/output, rate limits, cancellation and budget guardrails.
- Data loss: versioned migrations, encrypted backups, restore drills, owner-controlled retention/deletion.

## Release blockers
No production release until authentication, authorization, gateway SSRF controls, consent enforcement, tenant isolation, key handling, backup/restore, abuse controls, and incident response have passed independent review and automated tests.
