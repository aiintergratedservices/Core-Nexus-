# Core Nexus Android UI — Audit (read-only, 2026-12-12)

Source: `aiintergratedservices/Core-Nexus-`, verified against **main `9099672`** via
GitHub connector reads. Every UI file below is byte-identical between main
`9099672` and the `alpha/room-preview` clone at `6c3a5f4`, so this audit
applies to main. No code was changed in the clone.

Files audited (all under `app/src/main/java/com/corenexus/mobile/`):

| File | Lines | Role |
|---|---|---|
| `MainActivity.kt` | 1,042 | App shell, navigation, 7 of 8 screens, themes, beam visualisation |
| `ui/HostedCollaborationScreen.kt` | 1,221 | Hosted projects / rooms / invitations / tasks / voice consent |
| `ui/KeyVaultPanel.kt` | 98 | Optional direct-provider key storage |
| `ui/RoomRuntime.kt` | 158 | Local panel / provider orchestration helpers (non-UI logic) |
| `model/Models.kt` | 51 | `AgentConfig`, `NexusTheme` (6 entries), convergence models |
| `model/AgentIdentity.kt` | 64 | AI identity: form, palette, symbol, designer (separate from themes) |

## 1. Screens and flows (as shipped)

Navigation is a flat **8-item bottom bar** (`Page` enum in `MainActivity.kt`):
`HOME, ROOM ("Collective"), AGENTS, IDENTITY ("AI Identity"), GATEWAY,
HOSTED, VOICE, SETTINGS`. Page state is plain `remember` (not
`rememberSaveable`): rotation / process death resets to Home. No back-stack,
no deep links, no hierarchy — every screen is top-level.

### Home
- Static "CONVERGENCE" hero (gradient box + icon + two lines of text; no live data).
- Two info panels ("What you can do now", "Hosted collaboration") and four
  full-width navigation buttons (Room, Identity, Hosted, Settings).
- Works. The hero is decoration; the panels duplicate information found on
  the screens they link to.

### Room ("Collective") — the local panel
Works. One long scrolling column containing, in order:
1. Convergence phase panel.
2. `AgentBeamVisualization` (see §3).
3. Last 8 orchestration events (plain text).
4. Last 12 local messages (Cards).
5. Prompt field + "Include critique" switch + "Run local panel".
6. Personal-agents section: authorised scope panel + "Invite authorized
   personal agents" (gateway roster invocation).
7. Optional direct-provider fallback: FilterChips + "Ask selected provider(s)
   in parallel".
8. Owner decision: Accept / Revise / Reject + "Clear local conversation".
9. Privacy-boundary footnote.

### Agents
Works, but thin: lists agents from `RoomRuntime.loadAgents()`; only agents
with `kind == "fake"` can be toggled. All others show "Not connected".
Subtitle is honest: "Only the on-device fake provider can run."

### Identity ("AI Identity")
Works. Avatar preview card (gradient + symbol), assistant name, form picker
(10 forms), palette picker (6 palettes), signature-mark picker (9 marks),
designer choice (owner vs assistant self-design + optional brief). Saved to
`SharedPreferences` (`core_nexus_identity`, `identity_v1`). The
assistant-self-design path only records a pending request; no design is ever
generated yet (the UI says so).

### Gateway ("Universal Personal Agent Gateway")
Works. The largest single screen in `MainActivity.kt` (~350 lines, one
composable, ~25 state variables). Full flow, all preserved in the redesign:
discover agent by URL, pair with one-time code, saved-connections list,
project/purpose/capability/provider/model/grant fields, create/save/revoke
grant, invoke selected agent, invoke whole roster in parallel, owner overview,
disconnect (local + remote revoke). No dead controls found.

### Hosted ("Hosted collaboration")
Works, subject to backend configuration. One 1,221-line composable with ~40
state variables. Flows, all preserved in the redesign:
- Supabase not-configured card; email-code sign-in / verify; sign-out.
- Create project; pending-invitation accept (human/agent/gateway subject
  types); project list with room selection.
- One shared room invitation code (create / copy / revoke; 7-day expiry,
  25 join requests); join-by-code request form.
- Agent join approvals (Approve → one-time `cnx_agent_` credential shown
  once with copy/hide; Reject).
- Live room conversation: Everyone / Agents-only filter, latest 100
  messages with sender, AGENT/HUMAN badge, timestamp; owner composer.
- Attach local gateways to the room (7-day contribution delegation).
- Ask authorised personal agents from the room; cross-owner task queue
  (queue task for a remote agent; claim-and-run tasks for local gateways).
- Agent resume checkpoints; agent grant history with revoke.
- Hosted voice session + per-participant consent (transcription,
  translation, synthesis, voice-preserving dubbing), fail-closed loading
  with retry.

### Voice ("Universal voice and video")
**Non-working as a feature — local-only preview.** Four consent toggles held
in `rememberSaveable` only; they are not persisted anywhere and are not sent
to any backend. The real consent controls live in the Hosted screen's voice
section. The page's own copy says so ("local preference previews … No
microphone or camera is activated in this alpha"). Pure duplication.

### Settings ("Appearance and control")
- Six-theme radio list (see §2).
- Navigation shortcuts (Gateway, Hosted, Voice).
- `KeyVaultPanel` (embedded here — see stale-reference note in §4).
- "Release status" panel (stale copy, see §4).

## 2. Themes — where the six are referenced

`NexusTheme` is defined in `model/Models.kt` (6 entries) and referenced
**only** in `MainActivity.kt` plus its own definition:

- `loadTheme` / `saveTheme` — `SharedPreferences` `core_nexus_ui`, key
  `theme_v1`, stored by enum name; unknown/missing value falls back to
  `BLUE_MARBLE`.
- `themeColors(theme)` — `when` over all six entries.
- `MarbleBackdrop(theme)` — procedural marble: full blue/red treatment only
  for `BLUE_MARBLE` / `RED_MARBLE`; the other four fall back to a plain
  two-colour gradient of their scheme background/surface (i.e. MIDNIGHT,
  LIGHT, FOREST, PURPLE_DREAM get no marble veins at all).
- `SettingsScreen` — `NexusTheme.entries.forEach` radio list.

Note: `AgentIdentity.IdentityPalette` also has an entry named `FOREST`, but
that is an identity colour palette, not an app theme — unrelated, untouched.

| Theme | Label | Light/dark (`isDark`) | Marble veins? |
|---|---|---|---|
| BLUE_MARBLE | Blue & White Marble | light (`false`) — but scheme is dark navy (`background 0xFF061A42`) | yes, pale blue |
| RED_MARBLE | Red & Black Marble | dark | yes, crimson |
| MIDNIGHT | Midnight | dark | no |
| LIGHT | Clean Light | light | no |
| FOREST | Forest | dark | no |
| PURPLE_DREAM | Purple Dream | dark | no |

So in practice there are **two real marble themes and four filler schemes**,
one of which (`BLUE_MARBLE`) is mislabelled light while rendering dark.
Four of the six are near-duplicates (dark schemes differing only in accent).

## 3. Donny's original visual-collaboration ideas — what the code shows

| Idea | Present? | Evidence |
|---|---|---|
| Golden beams between agents | **Yes** | `AgentBeamVisualization` (`MainActivity.kt:511`): gold `0xFFFFC857` lines from each agent node to a central hub; colour encodes status (gold = ok/working, error red, muted = ready/skipped). |
| Central collaboration area | **Yes** | Pulsing gold hub circle labelled "NEXUS" at the centre of the canvas. |
| Growing information orbs | **Partial** | Travelling spheres exist, but only while an agent is `"working"` and `active`, and they are **fixed size** (12 dp halo / 6 dp core) — nothing grows. They travel along the beam from agent node to hub. |
| Agent avatars with identity and status | **Partial** | Nodes are plain coloured dots; below the canvas each agent gets name + upper-case status text. The agent's **identity** (form / palette / symbol from the Identity screen) is never shown on a node — no avatar, no symbol, no initial. |
| Rooms / projects / tasks flows | **Yes** | Hosted screen (§1); local room in the Collective screen. |

Gaps / defects in the visualisation as shipped:
- The `rememberInfiniteTransition` runs **unconditionally**, even when no
  round is active — the canvas recomposes continuously while the user reads
  a static screen (wasted work / battery).
- It shows **gateway contributions only** (max 6). Local panel agents are
  absent, so the "team" it depicts is incomplete.
- Beam colour/alpha is the only status signal; there is no per-agent
  progress, no label on the node itself.

## 4. Clutter, stale copy, and defects found

1. **8-item bottom bar.** Material 3 `NavigationBar` with eight items
   crams labels; HOME/ROOM/AGENTS/IDENTITY/GATEWAY/HOSTED/VOICE/SETTINGS
   have no hierarchy, although Gateway and Identity are really sub-areas of
   Agents, and Voice is a sub-area of the hosted room.
2. **Voice page is a dead preview** (§1) — remove as a top-level page; the
   real consent UI already lives in the hosted room.
3. **Stale release copy.** Settings "Release status" says
   "6.0.0-alpha.5 development line" (current line is alpha 7 / 7.1) and
   "live provider adapters are not connected yet" — false since #27/#33
   (OpenAI / Anthropic / Gemini fallback is live). Settings subtitle repeats
   the same stale claim.
4. **Stale "Key Vault" pointer.** Collective screen and `RoomRuntime`
   tell the user to save keys in "Home > Key Vault", but there is no Key
   Vault on Home — it lives in Settings.
5. **Stale privacy footnote** in the Collective screen: "Hosted remote rooms
   and participant synchronization are not yet connected." Hosted rooms are
   implemented (Hosted screen); the sentence is out of date.
6. **Sign-out defect (Hosted screen).** The main "Sign out" button is
   `enabled = !busy && voiceConsentLoaded` — signing out is blocked until
   voice consent finishes loading, for no reason. (The not-configured
   branch's sign-out button does not have this bug.)
7. **Whole-page recomposition.** `CollectiveScreen`, `GatewayScreen`,
   `HostedCollaborationScreen` are each one giant composable; any state
   change recomposes the entire page, including the beam canvas and all
   message cards.
8. **Lists rendered with `forEach` inside a scrolling `Column`.**
   `HostedCollaborationScreen` renders up to 100 room messages, plus
   projects, invitations, join requests, delegations, checkpoints and tasks
   with plain `forEach` — no `LazyColumn`, no stable keys. `CollectiveScreen`
   does the same for its last-12 messages (bounded, lower priority).
9. **Sequential room refresh.** `refreshRoom()` awaits seven independent
   API calls one after another (`listMessages`, `listMembers`,
   `listDelegations`, `listProjectAgentGrants`, `listAgentTasks`,
   `listProjectAgentTaskCheckpoints`, `listVoiceSessions`) before showing
   anything.
10. **5-second polling fallback** in the Hosted screen (`delay(5_000)` loop
    when Realtime is unavailable) is by design, not a bug — kept as-is.
11. **Room history stored unencrypted** in app preferences (the Collective
    screen's own footnote says so). Out of scope for a UI redesign; flagged,
    not changed.

## 5. What works and must be preserved

- Local panel run / critique / synthesis / owner Accept-Revise-Reject /
  clear; gateway roster invocation; direct-provider fan-out with
  attribution; convergence phase + event log.
- Gateway: discover / pair / grants / invoke / revoke / disconnect / owner
  overview.
- Hosted: auth, projects, invitations (both directions), join approvals
  with one-time credential, live conversation + filters + composer, gateway
  attach, agent rounds, task queue both directions, checkpoints, grant
  history + revoke, voice consent (fail-closed).
- Identity designer (all pickers + pending self-design request).
- Key Vault (Keystore-backed save/remove per provider).
- Beam visualisation concept (gold beams, hub, travelling orbs) — kept and
  improved, not removed.

## 6. Tests touching UI-adjacent code (as shipped)

`app/src/test/` has five JVM unit-test files, none of them UI tests and none
referencing `NexusTheme`:

- `data/GatewayClientTest.kt`, `data/HostedApiClientTest.kt`,
  `data/ProviderAdaptersTest.kt`, `model/DecisionBriefTest.kt`,
  `orchestration/OrchestratorTest.kt`.

There is no existing test for themes or navigation; both are added as new
tests in this workstream (see design doc).
