# A2A / MCP interoperability — live-peer results

**Date:** 2026-12-12/13 (probes run Dec 12 ~22:50 CST / Dec 13 ~04:50 UTC)
**Branch:** `test/a2a-mcp-interop` (base main `9099672`, alpha 7)
**Scope:** the repo's A2A 1.0 HTTP+JSON client, A2A 1.0 JSON-RPC client, and MCP
Streamable HTTP client (`gateway/src/adapters/a2a/`, `gateway/src/adapters/mcp/`)
tested against real public peers. No signups, no accounts, no credentials, no
paid services. No deploys were triggered for this work: all validation is
local and in CI. (Owner constraint, Dec 12 22:47 CST: no Vercel deploy of any
kind without Donny's explicit approval for that specific deploy.)

## What was tested live

### A2A peers

| Peer | Binding | Discovery | Send | Follow-up | Verdict |
|---|---|---|---|---|---|
| SuperOptiX `a2a.superoptix.ai` | HTTP+JSON | PASS — card fetched, interface selected | **FAIL before fix:** HTTP 415; **PASS after fix** — task `TASK_STATE_COMPLETED`, real agent answer returned | `getTask` PASS — completed state + agent reply | **PASS after one-line client fix** (see below) |
| SuperOptiX `a2a.superoptix.ai` | JSON-RPC | PASS — card fetched, `/a2a/jsonrpc` selected | PASS — `SendMessage` returned task `TASK_STATE_WORKING` | `GetTask` PASS — `TASK_STATE_COMPLETED` | **PASS end to end** |
| AI SENSE `aisenseapi.com` | JSON-RPC | PASS — card fetched, `/a2a` selected | Text-only message: peer returns JSON-RPC `-32602` ("Name a skill in a data part… This agent has no language model and does not interpret free text."), surfaced by the client as `A2A_JSONRPC_ERROR` with `rpcCode -32602` | n/a — no task was created | **PASS on the error path; full task creation not possible with the text-only client** (see gaps) |

Notes on the A2A runs:

- The first SuperOptiX JSON-RPC `SendMessage` and the AI SENSE `SendMessage`
  each hit one transient timeout in the initial probe run (15 s client
  timeout); both were retried and then answered in ~1–2 s. The AI SENSE
  retry returned the documented `-32602` refusal immediately, so the first
  timeout was a slow/cold peer or network stall, not a client defect.
  No result in this document rests on a single timed-out attempt.
- The AI SENSE data-part call in the documented `agent-wake` shape was
  verified with plain `curl` (task created, `TASK_STATE_WORKING`), proving
  the peer works — the Core Nexus client simply cannot send data parts yet.
  Task id from that curl check is intentionally not recorded here: the peer's
  own docs say possession of a task id is the only credential for it.
- Manyfold was found in research but not tested: its A2A endpoints require
  per-agent ids and bearer tokens (an account), which is out of scope for
  no-signup probing.

### MCP peers (all Streamable HTTP, no auth)

Probed with the real `McpAdapterClient` (official SDK v2.5.0) under an
owner-style grant naming the tools discovered from the peer itself.

| Peer | Endpoint | Negotiated version | listTools | Tool call | Verdict |
|---|---|---|---|---|---|
| DeepWiki 4.0.2 | `https://mcp.deepwiki.com/mcp` | 2026-07-28 (`auto` and pinned `modern`) | PASS — 3 tools | `ask_wiki_question` PASS — real answer returned | **PASS** |
| Context7 4.9.9 | `https://mcp.context7.com/mcp` | 2026-07-28 (`auto` and `modern`) | PASS — 2 tools | `resolve-library-id` PASS — returned `/expressjs/express` | **PASS** |
| Microsoft Learn 1.0.0 | `https://learn.microsoft.com/api/mcp` | 2026-07-28 (`auto` and `modern`) | PASS — 3 tools | `microsoft_docs_search` PASS — valid round-trip (empty results for the probe query) | **PASS** |
| GitMCP 1.1.0 | `https://gitmcp.io/aiintergratedservices/Core-Nexus-` | 2025-03-26 (`auto`); pinned `modern` correctly refused | PASS — 4 tools | Not attempted (list only) | **PASS connect+list; call untested** |
| freeapi.watch 1.0.0 | `https://api.freeapi.watch/mcp` | 2025-06-18 (`auto`); pinned `modern` correctly refused | PASS — 6 tools | Not attempted (list only) | **PASS connect+list; call untested** |
| Library of Alexandria Press 0.2.0 | `https://mcp.libraryofalexandria.com/mcp` | 2026-07-28 (`auto`) | PASS — 27 tools | Not attempted (list only) | **PASS connect+list; call untested** |

Notes on the MCP runs:

- Two probe runs initially recorded `isError: true` tool results for
  Context7 and DeepWiki. Both were probe-argument mistakes, not client
  defects: the peers' own `tools/list` input schemas require `query`
  (Context7 `resolve-library-id`) and `repoName` (DeepWiki
  `ask_wiki_question`); the first probes sent `libraryName`-only and `repo`.
  Retried with the schema-correct arguments, both calls succeeded. The
  adapter faithfully returns the peer's `isError` payloads either way.
- The Library of Alexandria endpoint timed out once on `initialize`
  (SDK `Request timed out`); retried, it connected and listed 27 tools.
  Transient, not a client defect.
- Legacy-era servers (GitMCP 2025-03-26, freeapi.watch 2025-06-18) connect
  in `auto` mode and are refused in pinned `modern` mode with the SDK's
  `Version negotiation failed` error. That refusal is the designed behaviour
  of the pin, not a failure.

## Bug found and fixed by this testing

**HTTP+JSON client sent a non-standard request content type.**
`gateway/src/adapters/a2a/http-json-client.mjs` sent
`Content-Type: application/a2a+json` on `message:send`. SuperOptiX
(FastAPI) rejects that with HTTP 415: "Content type
'application/a2a+json' is not supported; use application/json". The A2A 1.0
HTTP+JSON binding uses `application/json`. Fix: one line — the client now
sends `application/json` (response `Accept` and response content-type
handling are unchanged; both peers' responses are `application/json`).
Test assertion in `http-json-client.test.mjs` updated to match. Verified
live after the fix: SuperOptiX HTTP+JSON discover → `message:send` →
`TASK_STATE_COMPLETED` → `getTask` with the agent's answer.

## Deliberately NOT changed: JSON-RPC method names

The client sends 0.3-style method names (`SendMessage`, `GetTask`,
`CancelTask`, `ListTasks`) on its 1.0 JSON-RPC binding. That looks wrong
against the A2A 1.0 spec text (which names `message/send`, `tasks/get`, …),
but both live peers that publish 1.0 cards accept the client's names:
SuperOptiX documents that both name sets reach the same handlers, and
AI SENSE's own documented examples use `SendMessage`/`GetTask`/`CancelTask`.
Renaming to the 1.0 spellings would risk breaking interop with AI SENSE,
whose docs show only the older names. The local reference peer therefore
accepts **both** name sets, mirroring SuperOptiX. If a future peer accepts
only the 1.0 names, add a fallback (retry with the alternate name set) —
do not silently rename.

## Local reference peers (CI, no network)

Because public peers are outside our control (they go down, change, and
rate-limit), the same interop surface is now pinned locally:

- `gateway/src/adapters/a2a/reference-peer.mjs` — deterministic in-process
  A2A 1.0 peer (loopback, ephemeral port): Agent Card advertising both
  bindings, HTTP+JSON `message:send` / `tasks/:id` / `tasks/:id:cancel`,
  JSON-RPC accepting both method-name sets. It enforces the
  `application/json`-only rule on `message:send` (415 otherwise), so the
  content-type regression above cannot come back silently. Tasks echo the
  caller's text; a message whose text is exactly `hold` stays
  `TASK_STATE_WORKING` so cancellation is exercisable.
- `gateway/src/adapters/a2a/reference-peer.test.mjs` — 5 tests: HTTP+JSON
  discover/send/get/cancel, the 415 regression test, JSON-RPC
  discover/send/get/list/cancel, JSON-RPC error surfacing (`-32001`), and
  both method-name sets.
- `gateway/src/adapters/mcp/reference-peer.test.mjs` — 2 tests: the real
  adapter against a hand-rolled legacy 2025-06-18 MCP server (plain JSON-RPC
  over POST, no SSE, no session id): `auto` mode connects/lists/calls, and
  pinned `modern` mode refuses. The tests skip cleanly when the optional
  `@modelcontextprotocol/client` SDK is not installed (plain `npm test`);
  they run for real in the `mcp-sdk-integration` CI job, which now also
  runs `npm test` after installing the pinned SDK.
- `.github/workflows/gateway-ci.yml` — `test/a2a-mcp-interop` added to the
  push branches so this branch's gateway CI runs without a PR, and the
  `mcp-sdk-integration` job now runs `npm test` with the real SDK installed.

Test results (local, Node 24): `npm test` in `gateway/` — **75 pass,
0 fail** (was 68 before this branch; +7 new). `node
src/adapters/mcp/sdk-smoke.mjs` still passes. The MCP legacy tests were
also verified to skip (2 skipped, 0 failed) with the SDK uninstalled.

## Gaps — still not implemented (unchanged from the handoff)

- A2A gRPC binding; streaming message/task subscription (SSE); file/media
  transfer and artifacts beyond the raw response; push notification
  configuration (both live A2A peers declare `pushNotifications: false`,
  so this could not have been tested live anyway).
- OAuth/OIDC acquisition: the A2A clients take a caller-supplied bearer
  value; the MCP client takes a token provider or OAuth provider. No
  authorization-code/device flow or token refresh exists in the repo.
- Inbound A2A server (other A2A clients calling Core Nexus as an A2A
  server): not implemented. The reference peer in this branch is a test
  fixture, not a shippable inbound server.
- DNS pinning / egress enforcement: both A2A and MCP clients reject private
  IP literals, but a public DNS name can still resolve/rebind to a private
  address. Production needs outbound DNS checks, IP pinning/revalidation,
  and egress firewall policy at the network boundary.
- A2A structured data parts: the JSON-RPC client sends text parts only.
  Peers like AI SENSE that require a `{skill, arguments}` data part cannot
  be fully driven (error path verified; task creation verified only via
  `curl`). Next step if AI SENSE-style peers matter: add an optional
  structured-parts parameter to `sendMessage` on both A2A clients.
- MCP stdio process launching: intentionally excluded (needs a separately
  reviewed sandboxed runner). MCP Tasks extension, resource subscriptions,
  resumable long-running tasks: not implemented.
- MCP tool calls were verified end to end for 3 of 6 peers; GitMCP,
  freeapi.watch, and Library of Alexandria were verified for connect +
  `tools/list` only. No MCP resources or prompts were exercised live
  (the fake-SDK suite covers grant filtering for those).
- No compatibility directory / sample-agent matrix exists yet; this
  document is the first peer matrix. No live two-owner or hosted-room
  verification is claimed here — that is separate work.

## What still needs Donny

- Nothing in this branch needs a deploy, an account, or a secret. No PR
  opened (Donny decides). Review the one-line content-type fix and the
  reference-peer tests when convenient.
- If AI SENSE-style structured-skill peers should be drivable, approve the
  follow-up to add structured data-part support to the A2A clients.
- Live-peer results are a snapshot (Dec 12–13, 2026). Public peers change
  or disappear; the local reference peers are the durable regression net.
