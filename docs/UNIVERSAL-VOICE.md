# Universal Voice and Video — Service Contract

## Participant preferences
Each participant selects spoken language, preferred listening language, translated audio/captions/both, original-audio preference, and accessibility/interrupt preferences.

## Separate consent capabilities
Consent is tracked separately for transcription, translation, speech synthesis, and voice-preserving/voice-cloned dubbing. Joining a room implies none of these. Voice-preserving dubbing is disabled unless the speaker explicitly opts in for that session and can revoke consent.

## Media event model
Each utterance event includes session/event IDs, speaker participant ID, source language and confidence, timestamped transcript segments, per-listener target language, translation text and uncertainty markers, optional synthesized audio reference, consent snapshot/policy decision, and interruption/turn-taking metadata.

## Runtime requirements
- Authenticated streaming media transport and speaker attribution/diarization.
- Streaming ASR, translation, and optional TTS.
- Per-listener routing/mixing; never broadcast one translated track to every listener by default.
- Low-latency partial updates with correction support.
- Original audio remains a listener-controlled option.
- Clearly label uncertain translations.
- Handle interruptions, overlapping speakers, reconnects, and network degradation.

## Privacy
Show when capture/transcription is active. Provide session-level consent visibility and revocation. Minimize retention; encrypt retained media in transit and at rest. Never train provider models on session media without separate explicit opt-in.

## Implementation status
This document specifies the 6.0 target contract. A screen or local mock event is not a live media service. Do not advertise real-time translated voice/video until transport, ASR, translation, per-listener routing, and consent enforcement pass end-to-end tests.
