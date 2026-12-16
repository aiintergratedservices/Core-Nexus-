/**
 * Personal Cascade engine (MVP slice, Dec 15 2026 vision).
 *
 * Pure, dependency-free routing/accounting logic shared by clients.
 * Honesty rules enforced here, not just in copy:
 *  - Consumer chat apps are "manual bridge" lanes and are NEVER auto-routed.
 *    Core Nexus does not drive consumer apps or harvest their quota.
 *  - Cascade pools only lanes the signed-in user lawfully controls
 *    (their own API keys, MCP grants, or their own gateway agent).
 *  - Quota numbers are user/provider-reported inputs; unknown stays unknown.
 *  - Savings are an explicit estimate from caller-supplied inputs.
 */

export type ConnectorKind = "native-api" | "mcp" | "gateway" | "manual-bridge";
export type BudgetMode = "free-only" | "smart" | "quality" | "private";
export type TaskKind =
  | "research" | "code" | "copy" | "vision" | "voice" | "translate" | "general";
export type LaneHealth = "ok" | "degraded" | "down" | "unknown";

export const CONNECTOR_LABELS: Record<ConnectorKind, { en: string; es: string }> = {
  "native-api": { en: "Native API", es: "API nativa" },
  mcp: { en: "MCP", es: "MCP" },
  gateway: { en: "Gateway", es: "Puerta de enlace" },
  "manual-bridge": { en: "Manual bridge", es: "Puente manual" },
};

export interface Lane {
  id: string;
  provider: string;
  model: string;
  connector: ConnectorKind;
  /** True when this lane can run at $0 on the user's own free tier / device. */
  freeTier: boolean;
  /** True when data stays on the user's device / own gateway. */
  privateLane: boolean;
  /** Units used today (requests or tokens — caller's unit, kept consistent). */
  usedToday: number;
  /** Daily cap in the same unit, or null when the provider cap is unknown. */
  dailyLimit: number | null;
  /** Epoch ms of next quota reset, or null when unknown. */
  resetsAtMs: number | null;
  costTodayUsd: number;
  health: LaneHealth;
  /** 0..1 proficiency per task kind; missing = 0.5 neutral. */
  proficiency: Partial<Record<TaskKind, number>>;
  /** Typical latency, lower is better; null = unknown. */
  latencyMs: number | null;
}

export const SOFT_STOP_RATIO = 0.8;

export function laneUsageRatio(lane: Lane): number | null {
  if (lane.dailyLimit === null || lane.dailyLimit <= 0) return null;
  return Math.min(1, Math.max(0, lane.usedToday / lane.dailyLimit));
}
export function laneRemaining(lane: Lane): number | null {
  if (lane.dailyLimit === null) return null;
  return Math.max(0, lane.dailyLimit - lane.usedToday);
}
export function isSoftStopped(lane: Lane): boolean {
  const r = laneUsageRatio(lane);
  return r !== null && r >= SOFT_STOP_RATIO && r < 1;
}
export function isHardStopped(lane: Lane): boolean {
  const r = laneUsageRatio(lane);
  return r !== null && r >= 1;
}
export function resetCountdownMs(lane: Lane, nowMs: number): number | null {
  if (lane.resetsAtMs === null) return null;
  return Math.max(0, lane.resetsAtMs - nowMs);
}

/** Lane card view-model: everything the dashboard shows at one glance. */
export interface LaneCard {
  id: string; provider: string; model: string;
  connectorLabel: { en: string; es: string };
  autoRoutable: boolean;
  usedToday: number; remaining: number | null; usageRatio: number | null;
  softStopped: boolean; hardStopped: boolean;
  resetInMs: number | null; costTodayUsd: number; health: LaneHealth;
  freeTier: boolean; privateLane: boolean;
}
export function laneCard(lane: Lane, nowMs: number): LaneCard {
  return {
    id: lane.id, provider: lane.provider, model: lane.model,
    connectorLabel: CONNECTOR_LABELS[lane.connector],
    autoRoutable: lane.connector !== "manual-bridge",
    usedToday: lane.usedToday, remaining: laneRemaining(lane),
    usageRatio: laneUsageRatio(lane),
    softStopped: isSoftStopped(lane), hardStopped: isHardStopped(lane),
    resetInMs: resetCountdownMs(lane, nowMs),
    costTodayUsd: lane.costTodayUsd, health: lane.health,
    freeTier: lane.freeTier, privateLane: lane.privateLane,
  };
}

/**
 * Default lane catalog. Limits are null on purpose: free quotas change on
 * provider terms, so the app asks the user / reads provider headers instead
 * of hard-coding numbers that silently go stale.
 */
export function defaultLanes(): Lane[] {
  const base = {
    usedToday: 0, dailyLimit: null, resetsAtMs: null, costTodayUsd: 0,
    health: "unknown" as LaneHealth, latencyMs: null,
  };
  return [
    { ...base, id: "gemini", provider: "Google Gemini", model: "flash-class (set model)",
      connector: "native-api", freeTier: true, privateLane: false,
      proficiency: { research: 0.85, general: 0.85, vision: 0.85, translate: 0.85, code: 0.75 } },
    { ...base, id: "groq", provider: "Groq", model: "set model",
      connector: "native-api", freeTier: true, privateLane: false,
      proficiency: { general: 0.75, copy: 0.75, code: 0.7 } },
    { ...base, id: "openrouter", provider: "OpenRouter", model: "free models (set model)",
      connector: "native-api", freeTier: true, privateLane: false,
      proficiency: { general: 0.75, research: 0.7, code: 0.75 } },
    { ...base, id: "nvidia-nim", provider: "NVIDIA NIM", model: "set model",
      connector: "native-api", freeTier: true, privateLane: false,
      proficiency: { code: 0.8, general: 0.75 } },
    { ...base, id: "cloudflare", provider: "Cloudflare Workers AI", model: "set model",
      connector: "native-api", freeTier: true, privateLane: false,
      proficiency: { general: 0.65, copy: 0.65 } },
    { ...base, id: "claude-api", provider: "Anthropic Claude", model: "set model",
      connector: "native-api", freeTier: false, privateLane: false,
      proficiency: { code: 0.95, copy: 0.95, research: 0.9, general: 0.95 } },
    { ...base, id: "openai-api", provider: "OpenAI", model: "set model",
      connector: "native-api", freeTier: false, privateLane: false,
      proficiency: { code: 0.9, general: 0.9, voice: 0.9, vision: 0.9 } },
    { ...base, id: "grok-api", provider: "xAI Grok", model: "set model",
      connector: "native-api", freeTier: false, privateLane: false,
      proficiency: { research: 0.85, general: 0.85 } },
    { ...base, id: "personal-gateway", provider: "Your personal agent", model: "gateway agent",
      connector: "gateway", freeTier: true, privateLane: true,
      proficiency: { general: 0.8, research: 0.75, copy: 0.8 } },
    { ...base, id: "mcp-assistant", provider: "Assistant via MCP", model: "MCP connector",
      connector: "mcp", freeTier: true, privateLane: false,
      proficiency: { general: 0.7 } },
    { ...base, id: "claude-app", provider: "Claude app", model: "consumer app",
      connector: "manual-bridge", freeTier: true, privateLane: false, proficiency: {} },
    { ...base, id: "chatgpt-app", provider: "ChatGPT app", model: "consumer app",
      connector: "manual-bridge", freeTier: true, privateLane: false, proficiency: {} },
    { ...base, id: "copilot-app", provider: "Copilot app", model: "consumer app",
      connector: "manual-bridge", freeTier: true, privateLane: false, proficiency: {} },
  ];
}

export interface RouteRequest {
  task: TaskKind;
  mode: BudgetMode;
  /** Smart mode: max paid spend allowed today (USD). */
  paidCapUsdToday?: number;
  /** Paid spend already incurred today across lanes (USD). */
  paidSpentUsdToday?: number;
  /** User explicitly overrode the 80% soft-stop for this task. */
  overrideSoftStop?: boolean;
  /** Exclude these lane ids (e.g. author lane when picking a critic). */
  excludeLaneIds?: string[];
}
export interface RouteDecision {
  lane: Lane | null;
  /** Ranked eligible lanes, best first (lane === ranked[0] ?? null). */
  ranked: Lane[];
  /** Plain-language reasons lanes were excluded — shown, never hidden. */
  excluded: { laneId: string; reason: string }[];
}

function exclusionReason(lane: Lane, req: RouteRequest): string | null {
  if (req.excludeLaneIds?.includes(lane.id)) return "excluded for this task";
  if (lane.connector === "manual-bridge")
    return "manual bridge: you send it in that app yourself; never auto-routed";
  if (lane.health === "down") return "lane is down";
  if (isHardStopped(lane)) return "daily limit reached";
  if (isSoftStopped(lane) && req.mode !== "quality" && !req.overrideSoftStop)
    return "past 80% of today's limit (soft-stop; override to use)";
  if (req.mode === "free-only" && !lane.freeTier) return "paid lane in Free-only mode";
  if (req.mode === "private" && !lane.privateLane) return "not a private/on-device lane";
  if (req.mode === "smart" && !lane.freeTier) {
    const cap = req.paidCapUsdToday ?? 0;
    const spent = req.paidSpentUsdToday ?? 0;
    if (spent >= cap) return "paid cap for today reached in Smart mode";
  }
  return null;
}

export function laneScore(lane: Lane, req: RouteRequest): number {
  const prof = lane.proficiency[req.task] ?? 0.5;
  let score = prof * 100;
  if (req.mode === "smart" || req.mode === "free-only") {
    if (lane.freeTier) score += 15;
  }
  const ratio = laneUsageRatio(lane);
  if (ratio !== null) score -= ratio * 20; // prefer lanes with headroom
  if (lane.health === "degraded") score -= 25;
  if (lane.health === "unknown") score -= 5;
  if (lane.latencyMs !== null) score -= Math.min(10, lane.latencyMs / 1000);
  if (req.mode === "quality") score = prof * 100 - (lane.health === "degraded" ? 25 : 0);
  return score;
}

/** Deterministic proficiency routing. Ties break by lane id. */
export function route(lanes: Lane[], req: RouteRequest): RouteDecision {
  const excluded: RouteDecision["excluded"] = [];
  const eligible: Lane[] = [];
  for (const lane of lanes) {
    const reason = exclusionReason(lane, req);
    if (reason) excluded.push({ laneId: lane.id, reason });
    else eligible.push(lane);
  }
  const ranked = [...eligible].sort((a, b) => {
    const d = laneScore(b, req) - laneScore(a, req);
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
  return { lane: ranked[0] ?? null, ranked, excluded };
}

/** Peer critique: critic is never the author; different provider preferred. */
export function pickCritic(lanes: Lane[], authorLaneId: string, req: RouteRequest): Lane | null {
  const author = lanes.find((l) => l.id === authorLaneId);
  const decision = route(lanes, { ...req, excludeLaneIds: [authorLaneId, ...(req.excludeLaneIds ?? [])] });
  if (!author) return decision.lane;
  return decision.ranked.find((l) => l.provider !== author.provider) ?? decision.lane;
}

/* ---------------- Verification: citations + confidence ---------------- */

export interface Verification {
  citationCount: number;
  citations: string[];
  /** Sentences that look like factual claims but carry no citation marker. */
  uncitedClaimCount: number;
  /** 0..1. Heuristic, labeled as such in UI — not a truth guarantee. */
  confidence: number;
  flags: string[];
}
const CITATION_RE = /\[(\d{1,3})\]|https?:\/\/[^\s)]+/g;
export function verifyAnswer(text: string, opts: { criticAgreed?: boolean } = {}): Verification {
  const citations = [...text.matchAll(CITATION_RE)].map((m) => m[0]);
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 25);
  const claimRe = /\b(is|are|was|were|has|have|will|increased|decreased|percent|%|\$\d|\d{4})\b/i;
  const uncited = sentences.filter((s) => claimRe.test(s) && !CITATION_RE.test(s));
  CITATION_RE.lastIndex = 0;
  const flags: string[] = [];
  if (citations.length === 0) flags.push("no citations");
  if (uncited.length > 0) flags.push(`${uncited.length} claim(s) without a citation`);
  if (opts.criticAgreed === false) flags.push("critic disagreed");
  let confidence = 0.5;
  confidence += Math.min(0.3, citations.length * 0.1);
  confidence -= Math.min(0.3, uncited.length * 0.08);
  if (opts.criticAgreed === true) confidence += 0.15;
  if (opts.criticAgreed === false) confidence -= 0.2;
  return {
    citationCount: citations.length, citations,
    uncitedClaimCount: uncited.length,
    confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
    flags,
  };
}

/* ---------------- Prompt compression + cache ---------------- */

export interface CompressedPrompt {
  text: string; originalChars: number; compressedChars: number;
  savedRatio: number; cacheKey: string;
}
/** Lossless-ish squeeze: trim, collapse blank lines/spaces, drop exact duplicate lines. */
export function compressPrompt(prompt: string): CompressedPrompt {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of prompt.split("\n")) {
    const line = raw.replace(/[ \t]+/g, " ").trim();
    if (line === "") continue;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  const text = lines.join("\n");
  return {
    text, originalChars: prompt.length, compressedChars: text.length,
    savedRatio: prompt.length === 0 ? 0 : 1 - text.length / prompt.length,
    cacheKey: cacheKey(text),
  };
}
/** FNV-1a hash — cache identity only, never a security primitive. */
export function cacheKey(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return "cnx-" + h.toString(16).padStart(8, "0");
}
export class PromptCache<V> {
  private map = new Map<string, V>();
  constructor(private maxEntries = 128) {}
  get(prompt: string): V | undefined { return this.map.get(cacheKey(compressPrompt(prompt).text)); }
  set(prompt: string, value: V): void {
    const key = cacheKey(compressPrompt(prompt).text);
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      const first = this.map.keys().next().value;
      if (first !== undefined) this.map.delete(first);
    }
    this.map.set(key, value);
  }
  get size(): number { return this.map.size; }
}

/* ---------------- Quota-reset scheduling ---------------- */

export interface ScheduledTask {
  id: string; task: TaskKind; deferrable: boolean; createdAtMs: number;
}
export type ScheduleOutcome =
  | { action: "run-now"; laneId: string }
  | { action: "wait-for-reset"; runAtMs: number; laneId: string }
  | { action: "no-lane"; reason: string };
export function scheduleTask(
  lanes: Lane[], task: ScheduledTask, req: RouteRequest, nowMs: number,
): ScheduleOutcome {
  const decision = route(lanes, { ...req, task: task.task });
  if (decision.lane) return { action: "run-now", laneId: decision.lane.id };
  if (task.deferrable) {
    const candidates = lanes
      .filter((l) => l.connector !== "manual-bridge" && l.resetsAtMs !== null && l.resetsAtMs > nowMs)
      .filter((l) => req.mode !== "free-only" || l.freeTier)
      .filter((l) => req.mode !== "private" || l.privateLane)
      .sort((a, b) => (a.resetsAtMs! - b.resetsAtMs!) || a.id.localeCompare(b.id));
    if (candidates[0]) {
      return { action: "wait-for-reset", runAtMs: candidates[0].resetsAtMs!, laneId: candidates[0].id };
    }
  }
  return { action: "no-lane", reason: "No lane is available under the current budget mode." };
}

/* ---------------- Receipts + savings dashboard ---------------- */

export interface TaskReceipt {
  taskId: string; laneId: string; provider: string; connector: ConnectorKind;
  unitsUsed: number; costUsd: number; verification: Verification | null;
  atMs: number;
}
export interface SavingsSummary {
  tasksDone: number; freeTasks: number; paidSpendUsd: number;
  /** Estimate: what the same task count would cost at the caller's
   *  subscription-equivalent price, minus actual paid spend. Labeled estimate. */
  estimatedSavedUsd: number;
  freeUnitsRemaining: number | null; // null when any free lane cap is unknown
  lanesSoftStopped: number; lanesHardStopped: number;
}
export function savingsSummary(
  lanes: Lane[], receipts: TaskReceipt[],
  opts: { subscriptionEquivalentUsdPerTask: number },
): SavingsSummary {
  const paidSpendUsd = receipts.reduce((s, r) => s + r.costUsd, 0);
  const freeTasks = receipts.filter((r) => r.costUsd === 0).length;
  const freeLanes = lanes.filter((l) => l.freeTier && l.connector !== "manual-bridge");
  const freeUnitsRemaining = freeLanes.some((l) => l.dailyLimit === null)
    ? null
    : freeLanes.reduce((s, l) => s + (laneRemaining(l) ?? 0), 0);
  return {
    tasksDone: receipts.length, freeTasks, paidSpendUsd,
    estimatedSavedUsd: Math.round(
      (receipts.length * opts.subscriptionEquivalentUsdPerTask - paidSpendUsd) * 100) / 100,
    freeUnitsRemaining,
    lanesSoftStopped: lanes.filter(isSoftStopped).length,
    lanesHardStopped: lanes.filter(isHardStopped).length,
  };
}

/* ---------------- Accessibility + data-saver policy ---------------- */

export interface AccessibilityPrefs {
  voiceIn: boolean; voiceOut: boolean; readAloudHighlight: boolean;
  dyslexiaMode: boolean; plainLanguage: boolean; largeTargets: boolean;
  dataSaver: boolean; language: "en" | "es";
}
export const DEFAULT_ACCESSIBILITY: AccessibilityPrefs = {
  voiceIn: true, voiceOut: false, readAloudHighlight: true,
  dyslexiaMode: false, plainLanguage: false, largeTargets: true,
  dataSaver: false, language: "en",
};
export interface DataPolicy {
  textFirst: boolean; autoLoadImages: boolean; autoPlayVoice: boolean;
  maxPromptChars: number; compressPrompts: boolean;
}
export function dataPolicy(prefs: AccessibilityPrefs): DataPolicy {
  return prefs.dataSaver
    ? { textFirst: true, autoLoadImages: false, autoPlayVoice: false, maxPromptChars: 2000, compressPrompts: true }
    : { textFirst: false, autoLoadImages: true, autoPlayVoice: prefs.voiceOut, maxPromptChars: 4000, compressPrompts: true };
}

/** Plain-language pass: short sentences, common-word swaps, no meaning change claimed. */
const PLAIN_SWAPS: [RegExp, string][] = [
  [/\butilize\b/gi, "use"], [/\bapproximately\b/gi, "about"],
  [/\bpurchase\b/gi, "buy"], [/\bassist\b/gi, "help"],
  [/\brequire\b/gi, "need"], [/\bsufficient\b/gi, "enough"],
  [/\bprior to\b/gi, "before"], [/\bin order to\b/gi, "to"],
];
export function plainLanguage(text: string): string {
  let out = text;
  for (const [re, word] of PLAIN_SWAPS) out = out.replace(re, word);
  return out.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean).join("\n");
}
/** Sentences for read-aloud highlighting, in order. */
export function readAloudSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}
