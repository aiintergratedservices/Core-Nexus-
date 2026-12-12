# Test and Release Gates

## Unit tests
- Provider request/response parsing, sanitized errors, HTTPS/redirect policy, and bounded response handling.\n- Parallel multi-provider fan-out: bounded concurrency, stable result order, provider attribution, partial failure, and aggregate Convergence outcome.
- Gateway capability validation, grant scope, expiry, nonce replay, revocation, and credential non-disclosure.\n- Cross-owner task queue claim/complete/fail/cancel, expiry, revocation checks, and attributed message creation.
- Collective ownership, membership, attribution, and private-memory denial.
- Voice consent matrix; voice-preserving dubbing requires explicit synthesis consent.
- Convergence event state machine and reduced-motion mode.

## Integration tests
- Fake gateway/provider conformance suite.
- Cross-owner and cross-project isolation.
- Revocation during an active streamed operation.\n- Two-owner/two-gateway end-to-end task lifecycle against a dedicated non-production Supabase project.
- Provider timeout, cancellation, rate limit, malformed response, and retry bounds.
- Database migration forward/backward compatibility.
- Voice per-listener language routing and speaker attribution.

## Android tests
- Startup/navigation/state restoration on min and target API devices.
- Theme persistence, accessibility labels, dynamic text sizing, contrast, reduced motion.
- Keystore vault encryption/decryption, key invalidation, app backup exclusion.
- Offline, reconnect, airplane mode, and background/foreground transitions.\n- Parallel provider selection, partial failures, cancellation, and provider attribution.\n- Cross-device task queue notification, claim, completion, expiry, and recovery.

## Release checklist
- [x] Current main Android unit-test/debug build and CodeQL workflows pass.\n- [ ] Hosted API and PostgreSQL security workflows pass on the final release candidate revision.\n- [ ] Clean reproducible release-candidate build and tests.
- [ ] Debug APK artifact verified and installed on a physical Android device.
- [ ] Production signing key owner-controlled; never committed to repository.
- [ ] Dependency/license and vulnerability review.
- [ ] Privacy policy, terms, retention/deletion UX.
- [ ] Threat model and independent security review.
- [ ] Crash/performance and low-memory tests.
- [ ] Accessibility review.
- [ ] Backup/restore and incident-response drills.
- [ ] Feature flags clearly distinguish prototype, connected, and verified functionality.

A checked item requires evidence. A successful compile alone is not a production release.
