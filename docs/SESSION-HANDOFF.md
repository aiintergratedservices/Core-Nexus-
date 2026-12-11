# Session handoff — 2026-12-10

Repo: https://github.com/aiintergratedservices/Core-Nexus-
Branch to continue: `main`
Package: `com.corenexus.mobile`

## What a new agent should trust

Read this file, then `README.md` and `docs/6.0-ROADMAP.md`. Do not treat the UI copy as a claim that live providers, shared rooms, or voice transport work.

## Working

- Compose shell: Home, Collective, Agents, Gateway, Voice, Settings.
- Theme persistence for all six `NexusTheme` values.
- Voice consent switches are UI only. No microphone or camera permission.
- `LocalRoomStore` keeps attributed messages on device (`messages_v2`), with a legacy string reader.
- `SecretVault` is Android Keystore AES-GCM. Settings can save or remove an OpenAI key. Saving a key does not call OpenAI.
- `Orchestrator.runPanel` runs enabled agents whose kind has a `ProviderAdapter`. Only `fake` is registered. Convergence events come from that run.
- `AiProvider` clients exist for OpenAI-compatible HTTP, Anthropic, and Gemini. They require HTTPS, cap prompt and response size, and redact keys from error text. The room screen does not call them.
- GitHub Actions workflow `.github/workflows/android-debug-apk.yml` builds a debug APK on pushes to `main` and `release/6.0.0-alpha` when app or gradle files change. Artifact name: `core-nexus-6.0.0-alpha-debug`.

## Not done

- No account, no server runtime. `server/openapi.yaml` and `server/db/schema.sql` are contracts only.
- No gateway pairing.
- Cloud agent toggles are disabled on purpose.
- No instrumentation tests. JVM tests live in `app/src/test/.../OrchestratorTest.kt` and target `PanelOrchestrator`, which still exists beside `Orchestrator`.
- CI cancels older `main` runs in the same concurrency group. Only a green run's artifact is installable.

## Do not repeat

- Never commit `MainActivity.kt` as a placeholder or partial file. A bad push on 2026-12-10 wiped the activity; it was restored the same day.
- Do not silently route unknown provider kinds to the fake adapter.
- Do not log API keys or put them in room messages.

## Suggested next build

1. Confirm a green Actions artifact installs on a phone.
2. Add one explicit Run with saved OpenAI key action that uses `SecretVault` plus `ProviderClient` and writes an attributed message. Keep the fake panel as the offline default.
3. Point `OrchestratorTest` at `Orchestrator` or delete the duplicate `PanelOrchestrator` after tests move.
4. Add a unit test that a blank key is rejected and that error text does not contain the key.
