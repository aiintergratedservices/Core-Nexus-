import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultLanes, laneCard, route, pickCritic, verifyAnswer,
  compressPrompt, PromptCache, scheduleTask, savingsSummary,
  dataPolicy, DEFAULT_ACCESSIBILITY, plainLanguage, readAloudSentences,
  type Lane,
} from "../src/cascade.ts";

function lane(partial: Partial<Lane> & { id: string }): Lane {
  return {
    provider: partial.id, model: "m", connector: "native-api",
    freeTier: true, privateLane: false, usedToday: 0, dailyLimit: 100,
    resetsAtMs: null, costTodayUsd: 0, health: "ok", proficiency: {},
    latencyMs: null, ...partial,
  };
}

test("manual bridge lanes are labeled honestly and never auto-routed", () => {
  const lanes = defaultLanes();
  const card = laneCard(lanes.find((l) => l.id === "claude-app")!, 0);
  assert.equal(card.connectorLabel.en, "Manual bridge");
  assert.equal(card.connectorLabel.es, "Puente manual");
  assert.equal(card.autoRoutable, false);
  // Even with perfect proficiency and everything else down, no auto-route.
  const only = [lane({ id: "app", connector: "manual-bridge", proficiency: { code: 1 } })];
  const d = route(only, { task: "code", mode: "quality" });
  assert.equal(d.lane, null);
  assert.match(d.excluded[0].reason, /manual bridge/);
});

test("free-only never picks a paid lane; private only picks private lanes", () => {
  const lanes = [
    lane({ id: "paid-best", freeTier: false, proficiency: { code: 1 } }),
    lane({ id: "free-ok", proficiency: { code: 0.6 } }),
    lane({ id: "mine", connector: "gateway", privateLane: true, proficiency: { code: 0.5 } }),
  ];
  assert.equal(route(lanes, { task: "code", mode: "free-only" }).lane?.id, "free-ok");
  assert.equal(route(lanes, { task: "code", mode: "private" }).lane?.id, "mine");
  assert.equal(route(lanes, { task: "code", mode: "quality" }).lane?.id, "paid-best");
});

test("80% soft-stop excludes lane unless override or quality; 100% hard-stops always", () => {
  const lanes = [
    lane({ id: "tired", usedToday: 85, proficiency: { general: 0.95 } }),
    lane({ id: "fresh", usedToday: 10, proficiency: { general: 0.6 } }),
  ];
  assert.equal(route(lanes, { task: "general", mode: "smart" }).lane?.id, "fresh");
  assert.equal(
    route(lanes, { task: "general", mode: "smart", overrideSoftStop: true }).lane?.id, "tired");
  const dead = [lane({ id: "dead", usedToday: 100, proficiency: { general: 1 } })];
  assert.equal(route(dead, { task: "general", mode: "quality", overrideSoftStop: true }).lane, null);
  const card = laneCard(lanes[0], 0);
  assert.equal(card.softStopped, true);
  assert.equal(card.remaining, 15);
});

test("smart mode respects the paid cap", () => {
  const lanes = [lane({ id: "paid", freeTier: false, proficiency: { code: 1 } })];
  assert.equal(route(lanes, { task: "code", mode: "smart", paidCapUsdToday: 1, paidSpentUsdToday: 1 }).lane, null);
  assert.equal(route(lanes, { task: "code", mode: "smart", paidCapUsdToday: 1, paidSpentUsdToday: 0.5 }).lane?.id, "paid");
});

test("proficiency routing is deterministic and prefers headroom", () => {
  const lanes = [
    lane({ id: "b-lane", proficiency: { research: 0.8 }, usedToday: 0 }),
    lane({ id: "a-lane", proficiency: { research: 0.8 }, usedToday: 0 }),
    lane({ id: "busy", proficiency: { research: 0.82 }, usedToday: 70 }),
  ];
  const d = route(lanes, { task: "research", mode: "free-only" });
  assert.equal(d.lane?.id, "a-lane"); // tie -> id order; busy penalized for low headroom
});

test("peer critique: critic is never the author, different provider preferred", () => {
  const lanes = [
    lane({ id: "author", provider: "P1", proficiency: { code: 0.9 } }),
    lane({ id: "same-provider", provider: "P1", proficiency: { code: 0.95 } }),
    lane({ id: "other", provider: "P2", proficiency: { code: 0.8 } }),
  ];
  assert.equal(pickCritic(lanes, "author", { task: "code", mode: "free-only" })?.id, "other");
  assert.equal(pickCritic([lanes[0]], "author", { task: "code", mode: "free-only" }), null);
});

test("verification counts citations, flags uncited claims, scores confidence", () => {
  const good = verifyAnswer(
    "The limit resets daily [1]. See https://example.com/limits for the schedule [2].",
    { criticAgreed: true });
  assert.ok(good.citationCount >= 3);
  assert.ok(good.confidence > 0.7);
  const bad = verifyAnswer(
    "Revenue increased 40 percent in 2026 and will keep growing every year.",
    { criticAgreed: false });
  assert.equal(bad.citationCount, 0);
  assert.ok(bad.uncitedClaimCount >= 1);
  assert.ok(bad.confidence < 0.5);
  assert.ok(bad.flags.some((f) => f.includes("critic")));
});

test("prompt compression dedupes, squeezes, and cache hits on equivalent prompts", () => {
  const c = compressPrompt("Hello   world\n\nHello world\nSecond line  \n");
  assert.equal(c.text, "Hello world\nSecond line");
  assert.ok(c.savedRatio > 0);
  const cache = new PromptCache<string>(2);
  cache.set("Hello   world\n\nSecond line", "answer");
  assert.equal(cache.get("Hello world\nSecond line"), "answer");
  cache.set("a", "1"); cache.set("b", "2"); // evicts oldest beyond cap
  assert.equal(cache.size, 2);
});

test("quota-reset scheduling defers deferrable tasks to earliest reset", () => {
  const now = 1_000_000;
  const lanes = [
    lane({ id: "late", usedToday: 100, resetsAtMs: now + 7200_000 }),
    lane({ id: "soon", usedToday: 100, resetsAtMs: now + 600_000 }),
    lane({ id: "app", connector: "manual-bridge", resetsAtMs: now + 60_000 }),
  ];
  const task = { id: "t1", task: "general" as const, deferrable: true, createdAtMs: now };
  const out = scheduleTask(lanes, task, { task: "general", mode: "free-only" }, now);
  assert.deepEqual(out, { action: "wait-for-reset", runAtMs: now + 600_000, laneId: "soon" });
  const urgent = scheduleTask(lanes, { ...task, deferrable: false },
    { task: "general", mode: "free-only" }, now);
  assert.equal(urgent.action, "no-lane");
  const ready = scheduleTask([lane({ id: "ok" })], task, { task: "general", mode: "free-only" }, now);
  assert.deepEqual(ready, { action: "run-now", laneId: "ok" });
});

test("savings dashboard is an explicit estimate; unknown caps stay unknown", () => {
  const lanes = defaultLanes(); // dailyLimit null -> remaining unknown
  const receipts = [
    { taskId: "1", laneId: "gemini", provider: "Google Gemini", connector: "native-api" as const,
      unitsUsed: 1, costUsd: 0, verification: null, atMs: 0 },
    { taskId: "2", laneId: "claude-api", provider: "Anthropic Claude", connector: "native-api" as const,
      unitsUsed: 1, costUsd: 0.5, verification: null, atMs: 0 },
  ];
  const s = savingsSummary(lanes, receipts, { subscriptionEquivalentUsdPerTask: 0.4 });
  assert.equal(s.tasksDone, 2);
  assert.equal(s.freeTasks, 1);
  assert.equal(s.paidSpendUsd, 0.5);
  assert.equal(s.estimatedSavedUsd, 0.3);
  assert.equal(s.freeUnitsRemaining, null);
});

test("data-saver is text-first; plain language + read-aloud sentences", () => {
  const saver = dataPolicy({ ...DEFAULT_ACCESSIBILITY, dataSaver: true });
  assert.equal(saver.textFirst, true);
  assert.equal(saver.autoLoadImages, false);
  assert.equal(saver.autoPlayVoice, false);
  assert.ok(saver.maxPromptChars < dataPolicy(DEFAULT_ACCESSIBILITY).maxPromptChars);
  assert.equal(plainLanguage("Utilize this in order to purchase approximately enough."),
    "use this to buy about enough.");
  assert.deepEqual(readAloudSentences("One. Two? Three!"),
    ["One.", "Two?", "Three!"]);
});

test("default catalog covers free lanes, gateway, MCP, manual bridges; no invented quotas", () => {
  const lanes = defaultLanes();
  const kinds = new Set(lanes.map((l) => l.connector));
  assert.deepEqual([...kinds].sort(), ["gateway", "manual-bridge", "mcp", "native-api"]);
  assert.ok(lanes.every((l) => l.dailyLimit === null));
  assert.ok(lanes.filter((l) => l.freeTier && l.connector === "native-api").length >= 5);
});
