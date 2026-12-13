# Core Nexus Android UI — Redesign (draft, 2026-12-12)

Status: **local draft only.** Not built, not pushed, no CI run yet. Build
verification is PENDING CI on the branch once Donny approves the push.
Nothing here is installed or live.

## 1. Goals

Streamlined, efficient, simple to use, visually pleasing — without losing
any working functionality. Donny's original visual-collaboration ideas
(golden beams, growing information orbs, central collaboration area, agent
avatars with identity/status) are kept and finished, not dropped.

## 2. Navigation — 8 top-level pages → 5

| Before (8) | After (5) | Reason |
|---|---|---|
| Home | **Home** | Keep. Trimmed to hero + one panel + three actions. |
| Room ("Collective") | **Room** | Keep. The local panel + beam visualisation. |
| Agents | **Agents** | Keep, expanded: team list + Gateway section + Identity section. |
| Identity | — (section inside Agents) | It designs *an agent's* identity; it is not a top-level destination. All pickers preserved. |
| Gateway | — (section inside Agents) | Gateway connects *agents*; it belongs with the team. Full flow preserved verbatim. |
| Hosted | **Projects** | Renamed: users think "my projects", not "hosted". Same screen, same flows. |
| Voice | — (removed) | Local-only preview toggles with no persistence and no backend (§audit 1, 4.2). The real per-participant consent UI already lives in the Projects room voice section. Nothing functional is lost. |
| Settings | **Settings** | Keep. Theme choice + Key Vault + corrected release status. |

Page state moves to `rememberSaveable` so rotation / process death no longer
resets to Home. Destination list lives in `ui/Navigation.kt`
(`NexusDestination`: HOME, ROOM, PROJECTS, AGENTS, SETTINGS) so the
five-destination invariant is unit-testable.

## 3. Screen inventory — keep / remove / move

- **Keep as a screen:** Home, Room, Projects, Settings.
- **Keep as a section inside Agents:** agent team list, Gateway (entire
  flow), Identity designer (entire flow).
- **Remove as a screen:** Voice (preview-only; see above). Its explanatory
  copy ("No microphone or camera is activated in this alpha") is already
  stated in the Projects room voice section.
- **Remove as UI:** the six-theme radio list (replaced by §4).
- **Keep, unchanged in behaviour:** Key Vault panel, beam visualisation
  concept, all Hosted flows (auth, projects, invitations both directions,
  join approvals + one-time credential, conversation + filters + composer,
  gateway attach, agent rounds, task queue both directions, checkpoints,
  grant history + revoke, voice consent fail-closed).

## 4. Themes — six → two

`NexusTheme` becomes exactly two entries:

```kotlin
enum class NexusTheme(val label: String, val isDark: Boolean) {
    LIGHT("Blue Marble · Light", false),
    DARK("Black & Red Marble", true)
}
```

- **LIGHT — blue marble with white interior.** Pale blue marble backdrop
  (blue stone, restrained pale veins, low alpha) over a white interior:
  `lightColorScheme`, blue primary, white surfaces. This is the blue-marble
  identity Donny already has, finally rendered light as its label always
  promised (the old `BLUE_MARBLE` was labelled light but rendered dark navy).
- **DARK — black and red.** The existing `RED_MARBLE` treatment kept
  as-is: black stone, crimson veins, dark scheme.
- **Removed:** `MIDNIGHT`, `LIGHT` ("Clean Light"), `FOREST`,
  `PURPLE_DREAM`. They had no marble veins (plain gradients) and were
  near-duplicates of each other and of the two marble themes. No unique
  visual identity is lost; the marble artwork is the product's signature.
- **Choice:** a simple three-row preference — **System default** (follows
  the device, the default for fresh installs), **Light**, **Dark** — stored
  as `ThemePreference` (`SYSTEM` / `LIGHT` / `DARK`) under the existing
  `theme_v1` key. Resolution is a pure function
  (`resolveTheme(preference, systemDark)`) in `model/Theme.kt`, unit-tested.
- **Migration:** saved values from the old six-theme enum map forward, so
  nobody's app breaks or resets unexpectedly:
  `BLUE_MARBLE`/`LIGHT` → `LIGHT`; `RED_MARBLE`/`MIDNIGHT`/`FOREST`/
  `PURPLE_DREAM` → `DARK`; unknown/missing → `SYSTEM`.
  (`IdentityPalette.FOREST` is an identity colour palette, not a theme —
  untouched.)

## 5. Visual collaboration — finishing Donny's original ideas

`AgentBeamVisualization` is kept and fixed:

- **Golden beams + central hub:** unchanged in look (gold `0xFFFFC857`,
  hub labelled NEXUS, beam colour = agent status).
- **Growing information orbs:** travelling spheres now **grow as they
  travel** — radius scales with progress along the beam toward the hub —
  and they only exist while an agent is genuinely `"working"` during an
  active round. Still driven by real round state, never decorative motion.
- **No wasted animation:** the infinite transition is composed **only**
  while a round is active (`AnimatedAgentBeams` vs `StaticAgentBeams`).
  When idle the canvas is static — no continuous recomposition, no battery
  drain while the user reads.
- **Whole team on the hub:** the beam now shows gateway contributions
  **plus** enabled local panel agents (status "ready"), capped at 6 nodes
  as before. Previously the local panel agents were invisible.
- **Avatars with identity and status:** nodes still show name + status
  below the canvas. Full identity rendering (form / palette / symbol on
  the node itself) is a follow-on: it needs `TextMeasurer`-based canvas
  text and a decision on how an agent's chosen symbol maps to a node.
  Recorded as a known limit, not silently claimed.

## 6. Performance approach

- `LazyColumn` with stable `key = { it.id }` for every real list in the
  Projects screen: room messages (up to 100), projects, invitations, join
  requests, delegations, checkpoints, tasks. (Keys: `HostedMember` →
  `participantId`; checkpoint → `taskId + participantId`.)
- Lists that are small and bounded keep `forEach` but get Compose `key()`
  where they sit inside a lazy item (join requests, delegations, checkpoints
  inside their cards).
- Room screen messages stay a bounded `takeLast(12)` `forEach` — 12 cards
  do not justify a nested lazy list inside a scrolling page.
- The Room screen is split so the beam visualisation is a separate
  composable that only recomposes when its inputs change; the animation
  transition exists only while active (§5).
- `refreshRoom()` (Projects screen) fetches its seven independent lists in
  parallel with `coroutineScope { async { … } }` instead of seven sequential
  awaits. Same data, same order of display, faster load.
- No gratuitous animation added anywhere. The 5-second Realtime-fallback
  poll is unchanged (by design).
- `rememberSaveable` for page + form fields that already used it; no new
  state hoisting that would widen recomposition.

## 7. Correctness fixes folded into the redraft

1. **Sign-out no longer blocked by voice consent** (Projects screen):
   `enabled = !busy` instead of `!busy && voiceConsentLoaded`.
2. **Stale copy corrected:**
   - "Save each key in Home > Key Vault" → "Settings > Key Vault"
     (Collective screen + `RoomRuntime` error message).
   - Settings "Release status": alpha.5 → alpha 7 line; "live provider
     adapters are not connected yet" → connected (OpenAI / Anthropic /
     Gemini fallback); "Full live multi-provider orchestration" claim
     corrected to match the roadmap (live peer critique / coordinator
     synthesis still follow-on).
   - Collective privacy footnote: "Hosted remote rooms … are not yet
     connected" → points at the Projects tab, where hosted rooms live.
3. Nothing else about behaviour changes. In particular: no security check
   touched, no test weakened, no API call altered, no Kortana / Terminus /
   gateway code touched, no Camp LoJack reference anywhere.

## 8. Files drafted (mirror repo paths under `~/workspace/core-nexus-android-ui/`)

| Draft file | Change |
|---|---|
| `app/src/main/java/com/corenexus/mobile/model/Models.kt` | `NexusTheme`: six entries → `LIGHT`, `DARK` only. |
| `app/src/main/java/com/corenexus/mobile/model/Theme.kt` | **New.** `ThemePreference`, `resolveTheme()`, `migrateLegacyTheme()` — pure, unit-testable. |
| `app/src/main/java/com/corenexus/mobile/ui/Navigation.kt` | **New.** `NexusDestination` (5 entries) + labels. |
| `app/src/main/java/com/corenexus/mobile/MainActivity.kt` | Redraft: 5-destination nav, two-theme wiring, system-default, beam fixes (§5), Agents tab = team + Gateway + Identity sections, stale-copy fixes, `rememberSaveable` page. |
| `app/src/main/java/com/corenexus/mobile/ui/HostedCollaborationScreen.kt` | Redraft: `LazyColumn` + stable keys, parallel `refreshRoom()`, sign-out fix. All flows preserved. |
| `app/src/main/java/com/corenexus/mobile/ui/KeyVaultPanel.kt` | Unchanged behaviour; carried over (one comment line updated to point at Settings). |
| `app/src/main/java/com/corenexus/mobile/ui/RoomRuntime.kt` | One string fix only ("Settings > Key Vault"). |
| `app/src/test/java/com/corenexus/mobile/model/ThemeTest.kt` | **New.** Only two themes exist; system-default resolution; legacy migration for all six old names + unknown. |
| `app/src/test/java/com/corenexus/mobile/model/NavigationTest.kt` | **New.** Exactly five destinations; no VOICE / GATEWAY / IDENTITY top-level destination; labels present. |
| `docs/UI-AUDIT.md`, `docs/UI-REDESIGN.md` | This workstream's audit + design (not for the repo unless Donny wants them in). |

## 9. Test status / verification

- **New tests:** `ThemeTest`, `NavigationTest` (pure JVM unit tests, no
  device needed). Existing five test files untouched.
- **Build verification: PENDING.** Gradle cannot run in this environment
  (no Android SDK / Gradle execution here by task constraint). The redraft
  is written to compile against the existing sources; CI (`android-debug-apk`
  workflow: unit tests + `assembleDebug`) is the verification step, on the
  branch, once Donny approves the push. Do not present this as built or
  installed.
- **Not tested:** on-device rendering, contrast/accessibility of the new
  LIGHT scheme, rotation/process-death restore, physical-device acceptance.
  These need Donny's install of the CI-built APK (his step, after approval).

## 10. Known limits / follow-ons (not done here)

- Beam-node identity avatars (form/palette/symbol on the node) — needs
  canvas text work; recorded in §5.
- LIGHT-scheme contrast / accessibility pass — needs a device.
- The `Agents` tab is long (team + gateway + identity in one scroll);
  if it feels heavy on device, split Gateway into a sub-screen reached
  from the Agents tab rather than restoring a top-level tab.
- Room-history local storage is unencrypted (pre-existing; flagged in the
  audit, out of scope for a UI redesign).
