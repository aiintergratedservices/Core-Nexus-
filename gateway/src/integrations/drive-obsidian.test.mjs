import test from "node:test";
import assert from "node:assert/strict";
import {
  PREVIEW_CHARS,
  MAX_CONTENT_CHARS,
  createIntegrationRegistry,
  createMockDriveConnector,
  createMockObsidianConnector,
  createScope,
  normalizePath,
} from "./drive-obsidian.mjs";

const OWNER = "owner-alice";
const OTHER_OWNER = "owner-bob";
const PROJECT = "project-123";
const TASK = "task-456";

const driveItems = [
  { id: "drive-1", path: "/shared/design-brief.md", name: "design-brief.md", content: "Design brief: build the room preview.\nScope: alpha only.\n" },
  { id: "drive-2", path: "/shared/notes/long-note.md", name: "long-note.md", content: "x".repeat(PREVIEW_CHARS + 500) },
  { id: "drive-3", path: "/private/diary.md", name: "diary.md", content: "Private diary entry — must never leak.\n" },
  { id: "drive-4", path: "/shared/huge.md", name: "huge.md", content: "y".repeat(MAX_CONTENT_CHARS + 1) },
];

const obsidianItems = [
  { id: "note-1", path: "/vault/research/findings.md", name: "findings.md", content: "# Findings\n- The gateway contract is v1.0.\n" },
  { id: "note-2", path: "/vault/personal/journal.md", name: "journal.md", content: "Personal journal — private.\n" },
];

function registryWithMocks(t) {
  const registry = createIntegrationRegistry();
  registry.registerConnector(OWNER, createMockDriveConnector(driveItems));
  registry.registerConnector(OWNER, createMockObsidianConnector(obsidianItems));
  registry.registerConnector(OTHER_OWNER, createMockDriveConnector([
    { id: "drive-bob", path: "/shared/bob.md", name: "bob.md", content: "Bob's file.\n" },
  ]));
  return registry;
}

function driveScope(registry, overrides = {}) {
  return registry.createScope({
    ownerId: OWNER,
    projectId: PROJECT,
    taskId: TASK,
    purpose: "Research the room preview design",
    source: "google-drive",
    allowedRoots: ["/shared"],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxReads: 10,
    ...overrides,
  });
}

function obsidianScope(registry, overrides = {}) {
  return registry.createScope({
    ownerId: OWNER,
    projectId: PROJECT,
    purpose: "Pull research findings into the room",
    source: "obsidian",
    allowedRoots: ["/vault/research"],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxReads: 10,
    ...overrides,
  });
}

test("scope creation rejects bad input and empty roots allow nothing", () => {
  assert.throws(() => createScope({ ownerId: "", projectId: PROJECT, purpose: "x", source: "google-drive", allowedRoots: ["/a"], expiresAt: new Date().toISOString() }), TypeError);
  assert.throws(() => createScope({ ownerId: OWNER, projectId: PROJECT, purpose: "x", source: "dropbox", allowedRoots: ["/a"], expiresAt: new Date().toISOString() }), TypeError);
  assert.throws(() => createScope({ ownerId: OWNER, projectId: PROJECT, purpose: "x", source: "google-drive", allowedRoots: [], expiresAt: new Date().toISOString(), maxReads: 0 }), TypeError);
  const registry = createIntegrationRegistry();
  const scope = registry.createScope({
    ownerId: OWNER, projectId: PROJECT, purpose: "x", source: "google-drive",
    allowedRoots: [], expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  registry.registerConnector(OWNER, createMockDriveConnector(driveItems));
  assert.throws(
    () => registry.listItems({ ownerId: OWNER, projectId: PROJECT, scopeId: scope.scopeId, root: "/shared" }),
    (error) => error.code === "ROOT_NOT_ALLOWED",
  );
});

test("normalizePath rejects traversal segments", () => {
  assert.equal(normalizePath("shared//design-brief.md"), "/shared/design-brief.md");
  assert.throws(() => normalizePath("/shared/../private/diary.md"), /must not contain/);
});

test("drive listing returns metadata only, within allowed roots", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  const { items } = registry.listItems({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, root: "/shared" });
  assert.deepEqual(items.map((item) => item.id).sort(), ["drive-1", "drive-2", "drive-4"]);
  for (const item of items) assert.equal("content" in item, false);
  assert.equal(items.find((item) => item.id === "drive-1").name, "design-brief.md");
});

test("listing a root outside the scope is denied and audited", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  assert.throws(
    () => registry.listItems({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, root: "/private" }),
    (error) => error.code === "ROOT_NOT_ALLOWED",
  );
  const denials = registry.listAudit({ ownerId: OWNER }).filter((entry) => entry.event === "read.denied");
  assert.equal(denials.length, 1);
  assert.equal(denials[0].reason, "ROOT_NOT_ALLOWED");
  assert.equal(JSON.stringify(denials).includes("diary"), false, "audit must not contain content");
});

test("preview returns a bounded excerpt with attribution; full get returns content", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  const preview = registry.previewItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-2" });
  assert.equal(preview.excerptChars, PREVIEW_CHARS);
  assert.equal(preview.truncated, true);
  assert.equal(preview.attribution.source, "google-drive");
  assert.equal(preview.attribution.sourcePath, "/shared/notes/long-note.md");
  assert.equal(preview.attribution.scopeId, scope.scopeId);

  const full = registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-1" });
  assert.match(full.content, /Design brief/);
  assert.equal(full.attribution.source, "google-drive");
});

test("an item outside allowed roots cannot be previewed or retrieved by id", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  for (const method of ["previewItem", "getItem"]) {
    assert.throws(
      () => registry[method]({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-3" }),
      (error) => error.code === "ITEM_NOT_FOUND",
    );
  }
});

test("obsidian notes are scoped to the research folder only", () => {
  const registry = registryWithMocks();
  const scope = obsidianScope(registry);
  const { items } = registry.listItems({ ownerId: OWNER, projectId: PROJECT, scopeId: scope.scopeId, root: "/vault/research" });
  assert.deepEqual(items.map((item) => item.id), ["note-1"]);
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, scopeId: scope.scopeId, itemId: "note-2" }),
    (error) => error.code === "ITEM_NOT_FOUND",
  );
  const note = registry.getItem({ ownerId: OWNER, projectId: PROJECT, scopeId: scope.scopeId, itemId: "note-1" });
  assert.match(note.content, /gateway contract is v1\.0/);
  assert.equal(note.attribution.source, "obsidian");
});

test("oversized content is refused, never silently truncated", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-4" }),
    (error) => error.code === "CONTENT_TOO_LARGE",
  );
});

test("expired, revoked, and budget-exhausted scopes deny reads", () => {
  const registry = registryWithMocks();

  const expired = driveScope(registry, { expiresAt: new Date(Date.now() - 1_000).toISOString() });
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: expired.scopeId, itemId: "drive-1" }),
    (error) => error.code === "SCOPE_EXPIRED",
  );

  const revoked = driveScope(registry);
  registry.revokeScope({ ownerId: OWNER, scopeId: revoked.scopeId });
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: revoked.scopeId, itemId: "drive-1" }),
    (error) => error.code === "SCOPE_REVOKED",
  );

  const budgeted = driveScope(registry, { maxReads: 1 });
  registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: budgeted.scopeId, itemId: "drive-1" });
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: budgeted.scopeId, itemId: "drive-1" }),
    (error) => error.code === "READ_BUDGET_EXHAUSTED",
  );
});

test("scopes do not cross owners, projects, or tasks", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  // Another owner cannot use Alice's scope.
  assert.throws(
    () => registry.getItem({ ownerId: OTHER_OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-1" }),
    (error) => error.code === "SCOPE_NOT_FOUND",
  );
  // Wrong project or wrong task.
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: "project-other", taskId: TASK, scopeId: scope.scopeId, itemId: "drive-1" }),
    (error) => error.code === "SCOPE_DENIED",
  );
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: "task-other", scopeId: scope.scopeId, itemId: "drive-1" }),
    (error) => error.code === "SCOPE_DENIED",
  );
  // Unknown scope id.
  assert.throws(
    () => registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: "scope-does-not-exist", itemId: "drive-1" }),
    (error) => error.code === "SCOPE_NOT_FOUND",
  );
});

test("audit log records lifecycle and reads without content or credentials", () => {
  const registry = registryWithMocks();
  const scope = driveScope(registry);
  registry.listItems({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, root: "/shared" });
  registry.getItem({ ownerId: OWNER, projectId: PROJECT, taskId: TASK, scopeId: scope.scopeId, itemId: "drive-1" });
  registry.revokeScope({ ownerId: OWNER, scopeId: scope.scopeId });
  const events = registry.listAudit({ ownerId: OWNER }).map((entry) => entry.event);
  assert.deepEqual(events, ["scope.created", "item.listed", "item.retrieved", "scope.revoked"]);
  const serialized = JSON.stringify(registry.listAudit());
  assert.equal(serialized.includes("Design brief"), false);
  assert.equal(serialized.includes("diary"), false);
});

test("connector registration rejects bad sources and missing methods", () => {
  const registry = createIntegrationRegistry();
  assert.throws(() => registry.registerConnector(OWNER, { source: "dropbox", listItems: () => [], previewItem: () => null, getItem: () => null }), TypeError);
  assert.throws(() => registry.registerConnector(OWNER, { source: "google-drive", listItems: () => [] }), TypeError);
});
