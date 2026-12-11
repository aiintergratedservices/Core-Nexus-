# Session handoff — 2026-12-10 (later pass)

Repo: https://github.com/aiintergratedservices/Core-Nexus-
Branch to continue: `main`
Package: `com.corenexus.mobile`
Debug versionCode: 62

## Pickup

Read this file, then `README.md` and `docs/6.0-ROADMAP.md`. Do not treat UI copy as proof that shared rooms, the gateway, or voice transport work.

## Working on device

- Compose shell: Home, Collective, Agents, Gateway, Voice, Settings.
- Six themes, persisted.
- Voice switches are consent UI only. No mic or camera permission is declared.
- Collective runs `Orchestrator.runPanel` through `RoomRuntime` using the fake provider only. Replies, critique, synthesis, and a decision brief are stored in `LocalRoomStore`.
- After a panel, the owner can record Accept, Revise, or Reject. That line is attributed to Owner. It is not an automated action.
- `DecisionBrief.format` is covered by `DecisionBriefTest`.
- Settings includes `KeyVaultPanel` for an OpenAI key in `SecretVault`. Saving a key does not call the network. The room panel does not read that key.
- `AiProvider` clients for OpenAI-compatible HTTP, Anthropic, and Gemini exist and are not invoked by the room screen.
- INTERNET permission is in the manifest for those clients.

## Not done

- No accounts, no server process. `server/` is a contract only.
- No gateway pairing, no live voice.
- Cloud roster toggles stay off on purpose.
- `PanelOrchestrator` is a duplicate of the panel path. Tests still target it. Next agent should move `OrchestratorTest` onto `Orchestrator` and delete `PanelOrchestrator`.
- A saved OpenAI key is not yet used by an explicit "ask OpenAI" button.

## Do not repeat

- Never replace `MainActivity.kt` with a placeholder or a partial file.
- Do not route unknown provider kinds to the fake adapter.
- Do not log API keys or write them into room messages.
- Do not claim a market-ready product. This is a 6.0 alpha.

## APK

GitHub Actions workflow `.github/workflows/android-debug-apk.yml` builds on `main`. Artifact name: `core-nexus-6.0.0-alpha-debug`. Install only a green run. Sideload the debug package `com.corenexus.mobile.debug`.

## Next build, in order

1. Confirm the versionCode 62 artifact installs.
2. Add one explicit button that calls `ProviderClient` with the vault key and writes an attributed message. Keep the fake panel as the offline path.
3. Collapse `PanelOrchestrator` into `Orchestrator`.
4. Add a unit test that error text from `ProviderHttpGuard.sanitizeMessage` does not contain the key.
