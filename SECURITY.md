# Security Policy

Core Nexus handles project content, personal-agent permissions, provider integrations, and potentially sensitive collaboration data. Security reports are welcome and should be handled privately.

## Supported versions

Security fixes are currently targeted at the active `main` development line. Alpha builds are not recommended for sensitive or production workloads.

## Reporting a vulnerability

**Do not open a public issue or pull request for an exploitable vulnerability.**

Use GitHub's **Report a vulnerability** flow under the repository's Security tab / private vulnerability reporting, if enabled. Include:
- affected commit, branch, version, or component;
- a concise impact statement;
- reproducible steps or a minimal proof of concept;
- any prerequisites and the scope of affected data or permissions;
- suggested mitigation, if known.

Do not include real user data, live API keys, bearer tokens, passwords, or private gateway URLs in a report. Redact secrets before attaching logs.

If private vulnerability reporting is not enabled, contact the repository owner privately through an existing trusted channel and request a secure disclosure route. Do not publish exploit details while a report is awaiting acknowledgement.

## Response expectations

The project aims to acknowledge a credible report within seven calendar days, assess severity and affected releases, coordinate a fix and disclosure timeline with the reporter, and publish a security advisory when appropriate. These are goals, not a guaranteed SLA while the project is in alpha.

## Security boundaries

- Provider credentials remain in the user's gateway or secure local credential store.
- Never send Supabase service-role keys, signing keys, gateway owner credentials, or production secrets to the Android client.
- Cross-owner access must be enforced server-side and by PostgreSQL RLS, not only by UI checks.
- Revocation and expiry must be rechecked when a task is claimed and completed.
- Voice capture, transcription, translation, synthesis, and voice-preserving dubbing are separate consent capabilities.
- Agent output and imported content are untrusted data and must not silently authorize tool execution.

## Safe testing

Only test against systems and accounts you own or have explicit permission to assess. Do not perform denial-of-service tests, destructive tests, or cross-tenant probing against live users or production systems without written authorization.
