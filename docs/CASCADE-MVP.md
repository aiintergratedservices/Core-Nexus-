# Personal Cascade — MVP slice (staged Dec 15, 2026)

Vision: `~/workspace/core-nexus-vision/VISION-EXPANSION-2026-12-15.md` +
`NEEDS-FEATURE-MAP-2026-12-15.md`. Donny approved building Dec 15, 2026
9:50 PM CST. **Staged locally only — no push/merge/deploy without a warned
tap batch while Donny is present.**

## What this slice is
- `cascade/src/cascade.ts` — pure, dependency-free engine (the tested core):
  lane registry + honest connector labels (Native API / MCP / Gateway /
  Manual bridge), lane cards (used/remaining/reset/cost/health), budget modes
  (Free-only / Smart with paid cap / Quality / Private), 80% soft-stop +
  100% hard-stop, proficiency routing (deterministic, headroom-aware),
  peer critique (author ≠ critic, different provider preferred), verification
  (citation count, uncited-claim flags, confidence heuristic), prompt
  compression + cache, quota-reset scheduling for deferrable tasks, task
  receipts + "$ saved vs subscriptions" estimate, accessibility prefs +
  data-saver policy, plain-language pass, read-aloud sentences.
- `app/.../orchestration/Cascade.kt` — pure-Kotlin mirror (routing, soft-stop,
  critic, savings, plain language) + `CascadeTest.kt` JVM tests.
- `app/.../ui/CascadeScreen.kt` — Cascade section at the top of the Agents
  tab: savings card, budget-mode chips, lane cards with usage + soft-stop
  notice, manual-bridge honesty note, ask box with voice-in (speech
  recognizer) and read-aloud (TTS) with tap-a-sentence highlight, dyslexia
  spacing, plain language, voice-replies and data-saver toggles, EN/ES copy
  toggle. State is `rememberSaveable` + SharedPreferences (rotation-safe,
  large tap targets).

## Honesty rules enforced in code
- Consumer apps (Claude/ChatGPT/Copilot apps) are **manual bridges** and are
  never auto-routed; no consumer-app driving, no other people's quota pooling.
  Cascade pools only lanes the signed-in user lawfully controls.
- No invented quotas: default daily limits are `null` (unknown) until the
  user sets their provider limit or a provider header reports it.
- Savings are a labeled estimate from explicit inputs, not a promise.

## Verified / not verified
- `npm run test:cascade` — 12/12 pass (engine logic).
- Android Kotlin **not compiled locally** (no Gradle wrapper/SDK in this
  workspace); `CascadeTest.kt` runs in Android CI on the PR. Treat the UI as
  compile-unverified until CI is green on the exact commit.
- No live provider calls wired in this slice: lane usage is logged locally
  ("Log one use") until key-vault provider calls report real usage.

## Next slices (in order)
1. Wire real usage: provider clients report units/cost/reset headers into
   lane cards; user-editable daily limits per lane.
2. Orchestrator run: decompose → route subtasks → critic → verification →
   receipt in the room (uses existing Orchestrator/ProviderRegistry).
3. Manual-bridge share/paste-back flow; MCP onboarding copy + room tools.
4. Offline queue for deferrable tasks at quota reset (relay `run_at`).

## Tap batch to land (Donny present)
1. Push `feat/cascade-mvp` — 1 tap
2. Open PR — 1 tap
3. Merge after Android CI + cascade tests green — 1 tap (1 Vercel deploy;
   cascade engine is not in the API bundle, deploy is a no-op for users)
Total: **3 taps, 1 deploy.** No Neon SQL, no secrets, no env changes.
