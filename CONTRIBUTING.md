# Contributing to Core Nexus

Core Nexus welcomes independent developers, hobbyists, open-source maintainers, and organizations building compatible personal agents. You do not need a major-brand assistant or a specific model provider to contribute.

## Before opening a change

1. Read the [Universal Personal Agent Gateway contract](docs/GATEWAY-CONTRACT.md).
2. Read the [threat model](docs/THREAT-MODEL.md) and [Collective security model](docs/COLLECTIVE-SECURITY.md).
3. Open an issue first for large architecture changes, new network integrations, schema changes, or permission-model changes.
4. Keep changes focused and include tests and documentation.

## Local checks

From the repository root:

```sh
npm install
npm run typecheck:api
npm run test:api
```

Gateway:

```sh
cd gateway
npm install
npm test
```

Android:

```sh
./gradlew testDebugUnitTest
./gradlew assembleDebug
```

Run the relevant checks for the code you change. Database migration changes must include forward migration behavior and PostgreSQL security tests.

## Personal-agent compatibility

A gateway contribution should:
- implement the published discovery and invocation contract;
- expose only capabilities it actually supports;
- require owner-approved, project/purpose-scoped grants;
- keep provider keys and owner credentials inside the gateway;
- enforce expiry, revocation, replay protection, bounded inputs/outputs, and rate limits;
- avoid exporting private memories or unrelated conversations;
- preserve attribution and return structured, sanitized errors.

Brand names are not an allowlist. A hobby-built or self-hosted agent should be able to pass the same conformance tests as a commercial assistant.

## Security and privacy requirements

- Never commit API keys, tokens, passwords, private URLs, signing keys, or real user data.
- Never use a service-role key in Android, browser, or ordinary API request paths.
- Treat agent responses and imported content as untrusted data.
- Add negative authorization tests for any new endpoint, RPC, database policy, or delegation capability.
- Do not broaden sharing scopes as a convenience.
- Preserve human approval for consequential actions.

Report vulnerabilities privately using the process in [SECURITY.md](SECURITY.md), not as public issues.

## Pull requests

Include:
- the user problem and expected behavior;
- a concise implementation summary;
- tests run and their results;
- migration or deployment requirements;
- security/privacy implications;
- screenshots or short recordings for meaningful UI changes.

Do not claim a feature is production-ready based only on a successful compile. Clearly label prototypes, external configuration dependencies, and unverified device behavior.

## Project stewardship

The repository owner retains final merge and release authority. Contributions should be respectful, reviewable, and aligned with Core Nexus's human-ownership and interoperability principles.
