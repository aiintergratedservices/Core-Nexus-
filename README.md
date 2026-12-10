# Core Nexus 6.0 — Development Branch

Core Nexus is a human-owned collaboration platform where people, their personal agents, and independently selected AI providers work together in transparent project rooms.

**This is the 6.0 development line, not a claim of completion.** Working features must be distinguished from prototypes and external-service integrations.

## Product pillars
- Android-first native client, accessible themes, and event-driven Convergence visualization.
- Provider-neutral orchestration: parallel responses, critique, synthesis, and preserved disagreement.
- Universal Personal Agent Gateway: scoped invocation of an existing assistant without copying provider secrets.
- Multi-person project rooms with explicit, revocable, task-scoped agent delegation.
- Multilingual voice/video with per-listener translation and speaker consent.
- Owner-visible permissions, attribution, audit history, and human decision authority.

## Security invariants
1. Provider secrets never leave their existing assistant gateway.
2. Deny by default; every gateway action requires an authenticated, scoped, revocable grant.
3. Private memories and conversations are never shared wholesale or by default.
4. Transcription, translation, and voice synthesis are separate consent capabilities.
5. Agent/provider output is untrusted data, never executable instructions.
6. No silent autonomous device actions.

## 6.0 specifications
- docs/6.0-ROADMAP.md
- docs/GATEWAY-CONTRACT.md
- docs/COLLECTIVE-SECURITY.md
- docs/UNIVERSAL-VOICE.md

The earlier Android alpha ZIP is a reusable baseline, not the 6.0 deliverable. An APK is only declared available after a successful CI build artifact is verified.
