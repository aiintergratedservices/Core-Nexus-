import { isIP } from "node:net";
import { readFile } from "node:fs/promises";

/**
 * A deliberately small JSON Schema 2020-12 subset validator for the manifest
 * schema shipped with this package. It supports every keyword currently used
 * by adapter-manifest.schema.json and fails closed on unsupported schema
 * keywords so the runtime cannot silently accept an unvalidated field.
 */
function typeMatches(value, type) {
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (type === "array") return Array.isArray(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "null") return value === null;
  return false;
}

function isPrivateIpLiteral(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (family === 6) {
    return host === "::" || host === "::1" || host.startsWith("fc") ||
      host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") ||
      host.startsWith("fea") || host.startsWith("feb") || host.startsWith("::ffff:127.");
  }
  return false;
}

function validateNode(value, schema, path, errors) {
  const supportedKeywords = new Set([
    "$schema", "$id", "title", "description", "type", "additionalProperties",
    "required", "properties", "const", "enum", "minLength", "maxLength",
    "pattern", "format", "minItems", "maxItems", "uniqueItems", "items",
    "minimum", "maximum"
  ]);
  for (const keyword of Object.keys(schema)) {
    if (!supportedKeywords.has(keyword)) errors.push(`${path}: unsupported schema keyword '${keyword}'`);
  }
  if (schema.type && !typeMatches(value, schema.type)) {
    errors.push(`${path}: expected ${schema.type}`);
    return;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: value is not in the allowed set`);

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: is shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: exceeds ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: format does not match required pattern`);
    if (schema.format === "uri") {
      try { new URL(value); } catch { errors.push(`${path}: must be a valid URI`); }
    }
    if (schema.format === "date-time" && !Number.isFinite(Date.parse(value))) errors.push(`${path}: must be a valid date-time`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: is below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: exceeds maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: requires at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: exceeds ${schema.maxItems} items`);
    if (schema.uniqueItems) {
      const seen = new Set();
      for (const item of value) {
        const encoded = JSON.stringify(item);
        if (seen.has(encoded)) { errors.push(`${path}: items must be unique`); break; }
        seen.add(encoded);
      }
    }
    if (schema.items) value.forEach((item, index) => validateNode(item, schema.items, `${path}[${index}]`, errors));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: is required`);
    }
    const properties = schema.properties ?? {};
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) validateNode(item, properties[key], `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${path}.${key}: unknown property`);
    }
  }
}

/** Validate an untrusted adapter manifest. Never treat validity as owner consent. */
export function validateAdapterManifest(manifest, schema) {
  const errors = [];
  if (!schema || typeof schema !== "object") return { valid: false, errors: ["manifest schema is unavailable"] };
  validateNode(manifest, schema, "$", errors);
  if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) {
    const integration = manifest.integration ?? {};
    if (integration.runtime === "remote-service" || integration.runtime === "managed-connector") {
      if (typeof integration.endpoint !== "string") errors.push("$.integration.endpoint: required for remote services");
      else {
        try {
          const endpoint = new URL(integration.endpoint);
          if (endpoint.protocol !== "https:") errors.push("$.integration.endpoint: remote services must use HTTPS");
          if (isPrivateIpLiteral(endpoint.hostname)) errors.push("$.integration.endpoint: private or local address literals are not allowed for remote services");
          if (endpoint.username || endpoint.password) errors.push("$.integration.endpoint: embedded credentials are forbidden");
        } catch { /* The schema validator already reports an invalid URI. */ }
      }
    }
    const requested = manifest.permissionsRequested ?? [];
    const declared = new Set(manifest.capabilities ?? []);
    for (const permission of requested) {
      if (!declared.has(permission)) errors.push(`$.permissionsRequested: '${permission}' is not declared in capabilities`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export async function loadAdapterManifest(manifestUrl, schemaUrl = new URL("../../adapters/adapter-manifest.schema.json", import.meta.url)) {
  const [manifest, schema] = await Promise.all([
    readFile(manifestUrl, "utf8").then(JSON.parse),
    readFile(schemaUrl, "utf8").then(JSON.parse)
  ]);
  const result = validateAdapterManifest(manifest, schema);
  if (!result.valid) {
    const error = new Error("Adapter manifest validation failed");
    error.code = "INVALID_ADAPTER_MANIFEST";
    error.details = result.errors;
    throw error;
  }
  return manifest;
}

const FEATURE_NAMES = [
  "text", "structuredJson", "streaming", "progressEvents", "cancellation",
  "longRunningTasks", "webhooks", "fileArtifacts", "images", "audio", "video",
  "humanApproval", "idempotency", "resume", "multilingual"
];

/**
 * Return the least-privilege intersection of advertised, tested, implemented,
 * owner-granted, and project-policy features/capabilities. Missing inputs fail
 * closed; callers must pass explicit arrays/objects from trusted sources.
 */
export function negotiateAdapterCapabilities({
  manifest,
  testedCapabilities = [],
  supportedCapabilities = [],
  grantedCapabilities = [],
  policyCapabilities = [],
  testedFeatures = [],
  supportedFeatures = [],
  grantedFeatures = [],
  policyFeatures = []
}) {
  if (!manifest || !Array.isArray(manifest.capabilities) || !manifest.features) {
    throw new TypeError("A validated adapter manifest is required");
  }
  const sets = {
    declared: new Set(manifest.capabilities),
    tested: new Set(testedCapabilities),
    supported: new Set(supportedCapabilities),
    granted: new Set(grantedCapabilities),
    policy: new Set(policyCapabilities)
  };
  const enabledCapabilities = [...sets.declared].filter((capability) =>
    sets.tested.has(capability) && sets.supported.has(capability) &&
    sets.granted.has(capability) && sets.policy.has(capability)
  ).sort();
  const disabledCapabilities = [...sets.declared].filter((capability) => !enabledCapabilities.includes(capability)).map((capability) => ({
    capability,
    reason: !sets.tested.has(capability) ? "not-conformance-tested" :
      !sets.supported.has(capability) ? "not-supported-by-platform" :
      !sets.granted.has(capability) ? "not-owner-granted" : "blocked-by-project-policy"
  }));
  const featureSets = {
    tested: new Set(testedFeatures),
    supported: new Set(supportedFeatures),
    granted: new Set(grantedFeatures),
    policy: new Set(policyFeatures)
  };
  const enabledFeatures = {};
  const disabledFeatures = {};
  for (const feature of FEATURE_NAMES) {
    const declared = manifest.features[feature] === true;
    const enabled = declared && featureSets.tested.has(feature) &&
      featureSets.supported.has(feature) && featureSets.granted.has(feature) &&
      featureSets.policy.has(feature);
    enabledFeatures[feature] = enabled;
    if (declared && !enabled) {
      disabledFeatures[feature] = !featureSets.tested.has(feature) ? "not-conformance-tested" :
        !featureSets.supported.has(feature) ? "not-supported-by-platform" :
        !featureSets.granted.has(feature) ? "not-owner-granted" : "blocked-by-project-policy";
    }
  }
  const limitedMode = enabledCapabilities.length !== sets.declared.size ||
    Object.keys(disabledFeatures).length > 0;
  return {
    mode: limitedMode ? "limited" : "full",
    enabledCapabilities,
    disabledCapabilities,
    enabledFeatures,
    disabledFeatures
  };
}
