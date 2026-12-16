/**
 * Google Drive and Obsidian integrations — first working slice.
 *
 * Implements the design in docs/DRIVE-OBSIDIAN-DESIGN.md (blueprint §12, §13,
 * §49 Phase 4): per-user, per-project/per-task scoped, read-only access to an
 * owner's Drive files and Obsidian notes through an explicitly scoped
 * connector interface.
 *
 * Security boundaries (do not weaken):
 * - Core Nexus never receives credentials. A connector is supplied by the
 *   owning user's gateway, which holds the credential and talks to the
 *   external service. This module only calls the connector interface.
 * - Read-only by construction: the connector interface exposes no write
 *   operation, and scopes never authorize writes.
 * - Fail closed: any scope doubt (unknown, expired, revoked, budget spent,
 *   root outside the allowlist) denies the read before the connector runs.
 * - No content or credential ever enters the audit log — ids, paths, and
 *   timestamps only.
 * - Mocks below hold fixture text only and exist so tests run with no
 *   credentials and no network. They are not a live Drive/Obsidian client.
 */

export const SOURCES = Object.freeze(["google-drive", "obsidian"]);

/** Bounded owner-preview excerpt, in characters. */
export const PREVIEW_CHARS = 1_000;
/** Maximum full-item content, in characters. Larger items are refused. */
export const MAX_CONTENT_CHARS = 100_000;
/** Maximum items returned by one listing. */
export const MAX_LIST_ITEMS = 100;

function isNonEmptyString(value, max = 512) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function isValidId(value) {
  return isNonEmptyString(value, 256);
}

/** Normalize a path for prefix matching; rejects traversal segments. */
export function normalizePath(path) {
  if (typeof path !== "string" || !path) throw new TypeError("A non-empty item path is required");
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("Item path must not contain '.' or '..' segments");
  }
  return `/${segments.join("/")}`;
}

function pathIsWithin(path, root) {
  const normalizedPath = normalizePath(path);
  const normalizedRoot = normalizePath(root);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

function pathIsAllowed(path, allowedRoots) {
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return false;
  return allowedRoots.some((root) => {
    try {
      return pathIsWithin(path, root);
    } catch {
      return false;
    }
  });
}

function deny(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Create a read-only integration scope. A scope authorizes one owner, one
 * project (optionally one task), one source, and a set of allowed path roots,
 * for a bounded time and read budget. Empty `allowedRoots` allows nothing.
 */
export function createScope({
  ownerId,
  projectId,
  taskId = null,
  purpose,
  source,
  allowedRoots,
  expiresAt,
  maxReads = 50,
}) {
  if (!isValidId(ownerId)) throw new TypeError("ownerId is required");
  if (!isValidId(projectId)) throw new TypeError("projectId is required");
  if (taskId !== null && !isValidId(taskId)) throw new TypeError("taskId must be null or a non-empty string");
  if (!isNonEmptyString(purpose, 1024)) throw new TypeError("purpose is required");
  if (!SOURCES.includes(source)) throw new TypeError(`source must be one of: ${SOURCES.join(", ")}`);
  if (!Array.isArray(allowedRoots) || allowedRoots.some((root) => typeof root !== "string" || !root)) {
    throw new TypeError("allowedRoots must be an array of non-empty path roots");
  }
  const expires = new Date(expiresAt);
  if (Number.isNaN(expires.getTime())) throw new TypeError("expiresAt must be a valid date");
  if (!Number.isInteger(maxReads) || maxReads < 1) throw new TypeError("maxReads must be a positive integer");

  return {
    scopeId: `scope-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`,
    ownerId,
    projectId,
    taskId,
    purpose,
    source,
    allowedRoots: allowedRoots.map((root) => normalizePath(root)),
    expiresAt: expires.toISOString(),
    maxReads,
    readsUsed: 0,
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };
}

function scopeStatus(scope, now = Date.now()) {
  if (!scope) return "SCOPE_NOT_FOUND";
  if (scope.revokedAt) return "SCOPE_REVOKED";
  if (new Date(scope.expiresAt).getTime() <= now) return "SCOPE_EXPIRED";
  if (scope.readsUsed >= scope.maxReads) return "READ_BUDGET_EXHAUSTED";
  return null;
}

/**
 * Registry holding per-owner connectors and scopes. One registry instance
 * serves one gateway; scopes and connectors are keyed by owner so no owner
 * can reach another owner's integration.
 */
export function createIntegrationRegistry({ now = () => Date.now() } = {}) {
  const scopes = new Map();
  const connectors = new Map(); // ownerId -> Map(source -> connector)
  const audit = [];

  function addAudit(event, { ownerId, projectId, scopeId, source, itemId = null, itemPath = null, reason = null }) {
    audit.push({
      event,
      ownerId,
      projectId,
      scopeId,
      source,
      itemId,
      itemPath,
      reason,
      at: new Date(now()).toISOString(),
    });
  }

  function registerConnector(ownerId, connector) {
    if (!isValidId(ownerId)) throw new TypeError("ownerId is required");
    if (!connector || !SOURCES.includes(connector.source)) {
      throw new TypeError(`connector.source must be one of: ${SOURCES.join(", ")}`);
    }
    for (const method of ["listItems", "previewItem", "getItem"]) {
      if (typeof connector[method] !== "function") throw new TypeError(`connector.${method} must be a function`);
    }
    if (!connectors.has(ownerId)) connectors.set(ownerId, new Map());
    connectors.get(ownerId).set(connector.source, connector);
    return connector.source;
  }

  function createAndStoreScope(input) {
    const scope = createScope(input);
    scopes.set(scope.scopeId, scope);
    addAudit("scope.created", {
      ownerId: scope.ownerId,
      projectId: scope.projectId,
      scopeId: scope.scopeId,
      source: scope.source,
    });
    return scope;
  }

  function revokeScope({ ownerId, scopeId }) {
    const scope = scopes.get(scopeId);
    if (!scope || scope.ownerId !== ownerId) throw deny("SCOPE_NOT_FOUND", "Scope not found.");
    if (scope.revokedAt) return scope;
    scope.revokedAt = new Date(now()).toISOString();
    addAudit("scope.revoked", {
      ownerId: scope.ownerId,
      projectId: scope.projectId,
      scopeId: scope.scopeId,
      source: scope.source,
    });
    return scope;
  }

  function getScope(scopeId) {
    return scopes.get(scopeId) ?? null;
  }

  function listAudit({ ownerId } = {}) {
    return audit.filter((entry) => ownerId === undefined || entry.ownerId === ownerId);
  }

  /**
   * Check a scope before any connector call. Throws a coded error on the
   * first failing check (fail closed) and audits the denial. Returns the
   * scope and the owner's connector for the scope's source.
   */
  function authorize({ ownerId, projectId, taskId = null, scopeId, itemPath = null }) {
    const scope = scopes.get(scopeId);
    const denied = (code, message) => {
      addAudit("read.denied", {
        ownerId,
        projectId,
        scopeId,
        source: scope?.source ?? null,
        itemPath,
        reason: code,
      });
      throw deny(code, message);
    };
    if (!scope || scope.ownerId !== ownerId) denied("SCOPE_NOT_FOUND", "Scope not found.");
    if (scope.projectId !== projectId) denied("SCOPE_DENIED", "Scope does not cover this project.");
    if (scope.taskId !== null && taskId !== scope.taskId) {
      denied("SCOPE_DENIED", "Scope does not cover this task.");
    }
    const status = scopeStatus(scope, now());
    if (status === "SCOPE_REVOKED") denied("SCOPE_REVOKED", "Scope has been revoked.");
    if (status === "SCOPE_EXPIRED") denied("SCOPE_EXPIRED", "Scope has expired.");
    if (status === "READ_BUDGET_EXHAUSTED") denied("READ_BUDGET_EXHAUSTED", "Scope read budget is exhausted.");
    if (itemPath !== null && !pathIsAllowed(itemPath, scope.allowedRoots)) {
      denied("ROOT_NOT_ALLOWED", "Item is outside the scope's allowed roots.");
    }
    const connector = connectors.get(ownerId)?.get(scope.source);
    if (!connector) denied("CONNECTOR_NOT_REGISTERED", "No connector is registered for this owner and source.");
    return { scope, connector };
  }

  function attribution(scope, item) {
    return {
      source: scope.source,
      sourceId: item.id,
      sourcePath: item.path,
      ownerId: scope.ownerId,
      projectId: scope.projectId,
      taskId: scope.taskId,
      scopeId: scope.scopeId,
      retrievedAt: new Date(now()).toISOString(),
    };
  }

  function listItems({ ownerId, projectId, taskId = null, scopeId, root, limit = 20 }) {
    const { scope, connector } = authorize({ ownerId, projectId, taskId, scopeId, itemPath: root });
    const boundedLimit = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 20, MAX_LIST_ITEMS));
    const items = connector.listItems({ root: normalizePath(root), limit: boundedLimit }) ?? [];
    if (!Array.isArray(items)) throw new Error("Connector listItems must return an array");
    // Defense in depth: never leak an item outside the allowed roots, even
    // if the connector returns one.
    const visible = items
      .filter((item) => item && isValidId(item.id) && typeof item.path === "string" && pathIsAllowed(item.path, scope.allowedRoots))
      .slice(0, boundedLimit)
      .map((item) => ({
        id: item.id,
        path: normalizePath(item.path),
        name: item.name ?? item.path.split("/").pop(),
        kind: item.kind ?? "file",
        modifiedAt: item.modifiedAt ?? null,
        sizeBytes: item.sizeBytes ?? null,
      }));
    scope.readsUsed += 1;
    addAudit("item.listed", {
      ownerId, projectId, scopeId, source: scope.source, itemPath: normalizePath(root),
    });
    return { scopeId: scope.scopeId, items: visible };
  }

  function previewItem({ ownerId, projectId, taskId = null, scopeId, itemId }) {
    if (!isValidId(itemId)) throw deny("ITEM_NOT_FOUND", "Item not found.");
    const { scope, connector } = authorize({ ownerId, projectId, taskId, scopeId });
    const item = connector.previewItem({ id: itemId }) ?? null;
    if (!item || typeof item.path !== "string" || !pathIsAllowed(item.path, scope.allowedRoots)) {
      addAudit("read.denied", {
        ownerId, projectId, scopeId, source: scope.source, itemId, reason: "ITEM_NOT_FOUND",
      });
      throw deny("ITEM_NOT_FOUND", "Item not found.");
    }
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.slice(0, PREVIEW_CHARS) : "";
    scope.readsUsed += 1;
    addAudit("item.previewed", {
      ownerId, projectId, scopeId, source: scope.source, itemId, itemPath: normalizePath(item.path),
    });
    return {
      id: item.id,
      path: normalizePath(item.path),
      name: item.name ?? item.path.split("/").pop(),
      excerpt,
      excerptChars: excerpt.length,
      truncated: (item.excerpt ?? "").length > PREVIEW_CHARS || item.truncated === true,
      attribution: attribution(scope, item),
    };
  }

  function getItem({ ownerId, projectId, taskId = null, scopeId, itemId }) {
    if (!isValidId(itemId)) throw deny("ITEM_NOT_FOUND", "Item not found.");
    const { scope, connector } = authorize({ ownerId, projectId, taskId, scopeId });
    const item = connector.getItem({ id: itemId }) ?? null;
    if (!item || typeof item.path !== "string" || !pathIsAllowed(item.path, scope.allowedRoots)) {
      addAudit("read.denied", {
        ownerId, projectId, scopeId, source: scope.source, itemId, reason: "ITEM_NOT_FOUND",
      });
      throw deny("ITEM_NOT_FOUND", "Item not found.");
    }
    const content = typeof item.content === "string" ? item.content : "";
    if (content.length > MAX_CONTENT_CHARS) {
      addAudit("read.denied", {
        ownerId, projectId, scopeId, source: scope.source, itemId,
        itemPath: normalizePath(item.path), reason: "CONTENT_TOO_LARGE",
      });
      throw deny("CONTENT_TOO_LARGE", "Item content exceeds the maximum retrievable size.");
    }
    scope.readsUsed += 1;
    addAudit("item.retrieved", {
      ownerId, projectId, scopeId, source: scope.source, itemId, itemPath: normalizePath(item.path),
    });
    return {
      id: item.id,
      path: normalizePath(item.path),
      name: item.name ?? item.path.split("/").pop(),
      content,
      contentChars: content.length,
      modifiedAt: item.modifiedAt ?? null,
      attribution: attribution(scope, item),
    };
  }

  return {
    registerConnector,
    createScope: createAndStoreScope,
    revokeScope,
    getScope,
    listAudit,
    listItems,
    previewItem,
    getItem,
  };
}

/**
 * Mock connector holding in-memory fixture items. Used for tests and local
 * development only: no credentials, no network, no real Drive/Obsidian
 * access. A real connector implements the same three methods against the
 * owner's gateway-held credential.
 *
 * Item shape: { id, path, name?, kind?, content, modifiedAt?, sizeBytes? }
 * Paths must be absolute within the mock's root (e.g. "/project-brief.md").
 */
export function createMockConnector(source, items) {
  if (!SOURCES.includes(source)) throw new TypeError(`source must be one of: ${SOURCES.join(", ")}`);
  if (!Array.isArray(items)) throw new TypeError("items must be an array");
  const byId = new Map();
  for (const item of items) {
    if (!item || !isValidId(item.id) || typeof item.path !== "string" || typeof item.content !== "string") {
      throw new TypeError("Each mock item needs id, path, and string content");
    }
    byId.set(item.id, { ...item, path: normalizePath(item.path) });
  }

  return {
    source,
    listItems({ root, limit }) {
      const prefix = normalizePath(root);
      return [...byId.values()]
        .filter((item) => pathIsWithin(item.path, prefix))
        .slice(0, limit)
        .map(({ id, path, name, kind, modifiedAt, sizeBytes }) => ({
          id, path, name: name ?? path.split("/").pop(), kind: kind ?? "file", modifiedAt: modifiedAt ?? null, sizeBytes: sizeBytes ?? null,
        }));
    },
    previewItem({ id }) {
      const item = byId.get(id);
      if (!item) return null;
      return { ...item, excerpt: item.content.slice(0, PREVIEW_CHARS), truncated: item.content.length > PREVIEW_CHARS };
    },
    getItem({ id }) {
      return byId.get(id) ?? null;
    },
  };
}

export function createMockDriveConnector(items) {
  return createMockConnector("google-drive", items);
}

export function createMockObsidianConnector(items) {
  return createMockConnector("obsidian", items);
}
