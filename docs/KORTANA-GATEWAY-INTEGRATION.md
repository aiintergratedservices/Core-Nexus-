# Kortana ↔ Core Nexus Gateway Integration

## Preservation boundary

Kortana is a separate, existing Termux/K3 system. This integration must be additive and preservation-first.

- Do not edit, move, reinstall, reconfigure, restart, or stop existing Kortana/K3 services without explicit approval.
- TCP ports 3000–3005 remain reserved for Kortana Cascade. The Nexus gateway reference runtime defaults to 127.0.0.1:8787 and must not claim or probe those reserved ports.
- Do not run rebuild scripts or broad PM2 commands such as `pm2 delete all`.
- Do not copy provider API keys from Kortana into Core Nexus.
- Do not assume a route, authentication scheme, or provider invocation API that has not been verified.

## What is known

Kortana runs in Termux with K3 and PM2-managed services. Its existing provider connections are intended to remain inside Kortana. The Core Nexus gateway contract can call a narrowly scoped adapter, but the prior project handoff did not identify a verified external task-submit endpoint, authentication method, or response schema for Kortana.

## Integration sequence

1. **Read-only discovery:** identify the existing Kortana service's supported local task/agent invocation interface, authentication requirements, request schema, response schema, and safe health endpoint. Inspect source and configuration without printing environment files, secrets, memory contents, or provider keys.
2. **Adapter mapping:** implement a dedicated `invoke({ capability, input, purpose, projectId, signal })` adapter that calls only the verified Kortana interface. It must pass the approved task context and return a text result. It must not read or export Kortana provider secrets or private memory.
3. **Isolated gateway:** run the Core Nexus gateway as a separate process on loopback port 8787. Keep it outside the existing K3 service directories and PM2 process definitions until the owner explicitly approves a specific deployment change.
4. **Pairing and grant:** connect the Android app to `http://127.0.0.1:8787` when both run on the same Android device. Use owner-approved pairing and a project/task-scoped grant.
5. **Verification:** prove one approved invocation works, verify the provider key never leaves Kortana, verify unrelated memory is not included, and verify grant revocation blocks further calls.

## Stop conditions

If discovery finds no documented or safely callable Kortana interface, stop and report the missing interface. Do not invent an endpoint, scrape private process memory, expose internal ports, or change Kortana's architecture to force compatibility.


The integrated Android build also includes the free AI Identity Creator and the current owner-managed gateway controls. Verify both Android CI and gateway conformance CI before merging this branch.
