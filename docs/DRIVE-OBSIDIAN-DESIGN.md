# Google Drive and Obsidian integrations — design

**Status:** Design + first working slice (gateway reference runtime, branch
`feat/drive-obsidian-integrations`, 2026-12-12). Live Drive/Obsidian
connections are **not** built yet; see §7 for what remains.

**Sources:** Blueprint §12 (privacy-preserving personal knowledge sharing),
§13 (external services and tools), §14 (shared project knowledge base),
§49 Phase 4 (existing knowledge and tool integrations). This design is the
implementation of those sections for Drive and Obsidian only.

## 1. Principles

1. **Per-user ownership.** Every integration belongs to one owner. Core Nexus
   never inherits permissions from an agent's connected accounts: each
   integration has its own explicit authorization and scope (blueprint §13).
2. **Read-only where possible.** The first slice — and the default for both
   sources — is read-only. Writes and external actions need a separate,
   explicit owner approval per action (§5).
3. **Credentials stay with the owning user/gateway.** Core Nexus receives
   scoped access through a connector interface, never raw secrets. No OAuth
   tokens, refresh tokens, or API keys are stored in Core Nexus state, logs,
   room messages, or commits. A real Drive/Obsidian connector is supplied by
   the owner's own gateway, which holds the credential; the gateway calls the
   external service and hands Core Nexus only the retrieved, scoped content.
4. **Private by default.** Private memories and personal data are never
   shared wholesale. Sharing is per-item, per-project, and per-task, with a
   preview the owner can inspect before anything reaches a room (§4).
5. **Fail closed.** Any authorization, scope, expiry, or revocation doubt
   denies the read. Denials are audited, not silently skipped.

## 2. Scope model

A scope is the unit of authorization for one integration read session:

| Field | Meaning |
|---|---|
| `ownerId` | The owning user. Scopes never cross owners. |
| `projectId` | The Core Nexus project the material may feed. |
| `taskId` (optional) | Narrows the scope to one task. |
| `purpose` | Plain-language reason, shown to the owner at approval time. |
| `source` | `"google-drive"` or `"obsidian"`. One scope covers one source. |
| `allowedRoots` | Path/folder prefixes the scope may read (e.g. a Drive folder id, an Obsidian vault subfolder). Empty means "nothing is allowed" — never "everything". |
| `expiresAt` | Hard expiry; expired scopes deny. |
| `maxReads` | Read budget; exhausted scopes deny. |
| `revokedAt` | Owner revocation; immediate. |

Scopes mirror the gateway's existing grant model (`gateway/src/server.mjs`:
project/task-purpose-scoped grants, expiry, revocation, audit) and reuse its
vocabulary so the hosted API and gateway enforce the same rules.

## 3. Connector interface

A connector is the only thing that talks to an external service. Core Nexus
calls the interface; it never sees credentials or network details.

```js
// Implemented by the owning user's gateway / adapter.
{
  source: "google-drive" | "obsidian",
  // Metadata only — never content. Used for owner preview and room attribution.
  listItems({ root, limit }) -> [{ id, path, name, kind, modifiedAt, sizeBytes }]
  // Bounded excerpt for the owner approval preview (see §4).
  previewItem({ id }) -> { id, path, name, excerpt, excerptChars, truncated }
  // Full content, only after scope checks pass and (for room sharing) owner preview approval.
  getItem({ id }) -> { id, path, name, content, contentChars, modifiedAt }
}
```

Rules for connectors:

- `listItems` returns metadata only. Content is never returned by a listing.
- `previewItem` returns at most `PREVIEW_CHARS` (default 1,000) characters.
- `getItem` returns at most `MAX_CONTENT_CHARS` (default 100,000) characters;
  larger items are refused with `CONTENT_TOO_LARGE`, never silently truncated
  into a misleading partial.
- Connectors must not log, cache, or forward content outside the scope.
- A connector that throws, times out, or returns malformed data fails the
  read; Core Nexus never falls back to a broader scope or another source.

## 4. Sharing flow (preview → approve → contribute)

1. **Owner authorizes** a scope (source, project/task, allowed roots, expiry,
   read budget). The scope is recorded and auditable.
2. **Agent lists** metadata within the allowed roots. The owner (or the
   agent, for the owner) sees names/paths only — no content yet.
3. **Agent previews** a candidate item. The preview is a bounded excerpt the
   owner inspects to decide whether the content is task-relevant and safe
   to share.
4. **Owner approves** the specific item(s) for the specific room/task. There
   is no "approve everything in this folder" shortcut.
5. **Agent retrieves** the approved item(s) and contributes them to the room
   with source attribution (§6). The contribution is a sourced finding, not
   a wholesale memory dump.
6. **Scope expires or is revoked** when the task ends, the budget is spent,
   or the owner withdraws it. Revocation is immediate and audited.

## 5. Writes and external actions

Not in the first slice. When added, each write/external action requires:

- A separate write scope (read scopes never authorize writes).
- Explicit per-action owner approval naming the item, the action, and the
  destination.
- The same audit, expiry, and revocation rules as reads.
- No destructive actions (delete, move, overwrite) without an additional,
  explicit confirmation naming the exact item.

## 6. Attribution and audit

Every retrieved item contributed to a room carries:

- `source` (`google-drive` / `obsidian`), `sourcePath`/`sourceId`, owner id,
  retrieval time, and the scope id that authorized it.
- A verification marker distinguishing verified facts (owner-approved
  project documents) from unverified claims (agent-summarized excerpts),
  per blueprint §14.

Every scope lifecycle event and every read is appended to an audit log:
`scope.created`, `scope.revoked`, `scope.expired` (on denied use),
`item.listed`, `item.previewed`, `item.retrieved`, `read.denied`. Audit
entries contain ids, paths, and timestamps — never content or credentials.

## 7. What the first slice implements (and what remains)

**Implemented** (`gateway/src/integrations/drive-obsidian.mjs`,
`gateway/src/integrations/drive-obsidian.test.mjs`):

- Scope creation/validation, expiry, read budget, revocation, fail-closed
  denial with reason codes (`SCOPE_NOT_FOUND`, `SCOPE_EXPIRED`,
  `SCOPE_REVOKED`, `READ_BUDGET_EXHAUSTED`, `ROOT_NOT_ALLOWED`,
  `ITEM_NOT_FOUND`, `CONTENT_TOO_LARGE`).
- The connector interface above, enforced by the registry: every
  `listItems`/`previewItem`/`getItem` call is checked against the scope
  (owner, project, source, allowed roots) before the connector is touched.
- Read-only by construction: the interface exposes no write operation.
- Mock Drive and mock Obsidian connectors holding in-memory fixture data,
  so tests run with no credentials and no network.
- Bounded previews (1,000 chars) and bounded full reads (100,000 chars).
- Source attribution on every retrieved item and an append-only audit log
  (ids/paths/timestamps only, no content, no credentials).

**Remains (not started):**

1. Real Drive connector (OAuth via the owner's gateway; Drive API
   `files.list`/`files.get`, read-only scope `drive.readonly`).
2. Real Obsidian connector (local vault file read via the owner's gateway;
   vault path configured by the owner, never guessed; `.md` notes only).
3. Wiring scopes into the gateway HTTP server (`POST /v1/integrations/...`)
   and the hosted API (Supabase tables + RLS + migrations for scopes and
   audit), reusing the existing grant/audit patterns.
4. Owner approval UI/flow for the preview step (step 4 of §4) in the
   Android app and hosted room UI.
5. Write scopes and per-action approvals (§5).
6. Shared project knowledge-base ingestion (§14) fed by approved items.
7. Two-owner E2E tests: owner A cannot read owner B's scope or items.
8. Rate limiting / abuse throttling on integration reads, mirroring the
   gateway's existing invocation limits.

## 8. Security notes

- No secrets appear anywhere in this slice: mocks hold fixture text only.
- Path traversal is denied: item paths are matched against `allowedRoots`
  by normalized prefix; `..` segments never escape a root.
- Content size caps bound memory and room-message size.
- The audit log is append-only in the reference runtime; the hosted
  implementation must persist it in an owner-readable, tamper-evident store.
