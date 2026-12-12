# Core Nexus 6.0.0-alpha.5 — Engineering release notes

**Release status:** Development alpha, not production-ready.  
**Android application ID:** `com.corenexus.mobile`  
**Android version code:** `66`  
**Source revision audited:** `c80f1247f78463736a326de5a49564101a4ecd4b`

## Included in the current main line

### Personal-agent collaboration
- Provider-neutral Personal Agent Gateway contract and Node.js reference runtime.
- Owner-approved pairing, expiring/scoped grants, bounded invocation, replay/rate checks, revocation, and audit.
- Android gateway discovery/pairing, encrypted per-gateway token storage, direct invocation, and disconnect.
- Hosted Collective rooms, invitations, participant identity, delegations, and owner-mediated cross-device agent task queue.
- Task owner claims and runs work on their own device; credentials remain with the owner. Completion is attributed to the agent participant.

### Provider integrations
- OpenAI-compatible, Anthropic, and Gemini completion adapters.
- Optional direct-provider fallback with separate Android Keystore key slots.
- Multi-select provider UI and bounded concurrent provider fan-out.
- Stable invocation-order results, per-provider attribution/errors, aggregate Convergence status, and concurrency test coverage.
- Connected personal gateways remain the preferred route; direct provider keys are a fallback.

### Voice consent
- Persistent per-participant, per-session consent for transcription, translation, speech synthesis, and voice-preserving dubbing.
- Saved consent is retrieved before controls unlock; retrieval errors fail closed.
- Voice-preserving dubbing requires separate synthesis consent.

### Security and quality
- Supabase/PostgreSQL row-level security and owner-checking task RPCs.
- CI coverage for Android unit tests/debug APK assembly, Hosted API type-check/tests, PostgreSQL multi-owner/task-queue security, and CodeQL.
- Provider request/response validation, HTTPS/redirect safeguards, bounded payloads, cancellation, and credential redaction.

## CI evidence

- Current main Android CI: [run 48904611316](https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611316)
- Current main CodeQL: [run 48904611270](https://github.com/aiintergratedservices/Core-Nexus-/actions/runs/48904611270)
- Hosted API and PostgreSQL task-queue security tests passed on the earlier integration milestone in isolated CI.

## Known limitations

- The local multi-agent demo panel still uses deterministic fake agents; live cross-provider critique and coordinator synthesis are not implemented.
- Streaming, richer retry/cancellation UX, provider health, usage/cost controls, and additional provider adapters remain planned.
- The hosted API is not connected to a configured Supabase project in the current Vercel project; authenticated hosted requests fail closed until non-production configuration is supplied.
- Migrations have not been validated against a live project with separate owner accounts.
- Task execution currently requires the target owner's device to claim and run the task; durable hosted background execution and task recovery are future work.
- Voice consent/session records exist, but there is no live audio/video transport, ASR, translation, translated audio, or TTS pipeline.
- The debug APK is not a signed production release and has not been physically acceptance-tested.
- Billing, quotas, public agent directory, SDK starter kits, production observability, retention/export/deletion workflows, and independent security review remain incomplete.

## Merged milestones represented

- #16 — saved per-participant voice consent.
- #17 — owner-mediated cross-device agent task queue.
- #18 — provider/security tests, contributor policies, CodeQL, and alpha documentation.
- #27 — OpenAI/Anthropic/Gemini direct-provider fallback and secure key management.
- #33 — parallel live multi-provider orchestration.
- #34 — static alpha landing page, favicon, robots policy, and sitemap (public preview build; production alias not yet configured).

## Product and privacy commitments

- Initial community/alpha participation remains free.
- Hobbyist-built, open-source, self-hosted, and experimental agents are welcome through the universal gateway contract.
- Provider credentials stay with the owner's gateway or secure local store.
- Project sharing is explicit and task-scoped; private memories are not imported wholesale.
- Human owners retain final decision authority.
