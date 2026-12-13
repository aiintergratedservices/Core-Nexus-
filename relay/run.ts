/**
 * Core Nexus durable relay — thin CLI (DRAFT).
 *
 * Usage:
 *   CNX_API_BASE_URL=https://<api-origin> \
 *   CNX_AGENT_CREDENTIAL=cnx_agent_<...> \
 *   npx tsx relay/run.ts --once [--state relay-state.json]
 *   npx tsx relay/run.ts --loop [--interval-seconds 300] [--state relay-state.json]
 *
 * `--once` (default) runs one cycle and exits: 0 on success, 1 on a
 * failed cycle, 2 on invalid configuration. `--loop` repeats with the
 * configured interval (default 300 s, minimum 60 s) for a future
 * self-hosted run; it is NOT used by the GitHub Actions workflow.
 *
 * The credential comes from the environment only (a GitHub repo secret in
 * Actions, the host secret store when self-hosted). It is never logged,
 * never written to the state file, and never appears in an error message.
 * The state file holds only message/task ids and timestamps.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  emptyState,
  runRelayCycle,
  validateConfig,
  type RelayConfig,
  type RelayState,
} from "../server/src/relay.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadState(path: string): RelayState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<RelayState>;
    const base = emptyState();
    return {
      lastSeenMessageId: typeof parsed.lastSeenMessageId === "string" ? parsed.lastSeenMessageId : base.lastSeenMessageId,
      lastSeenMessageAt: typeof parsed.lastSeenMessageAt === "string" ? parsed.lastSeenMessageAt : base.lastSeenMessageAt,
      notifiedCredentialExpiryAt: typeof parsed.notifiedCredentialExpiryAt === "string" ? parsed.notifiedCredentialExpiryAt : base.notifiedCredentialExpiryAt,
      nudgedTasks: typeof parsed.nudgedTasks === "object" && parsed.nudgedTasks !== null ? parsed.nudgedTasks : {},
      consecutiveFailures: typeof parsed.consecutiveFailures === "number" ? parsed.consecutiveFailures : 0,
      lastSuccessAt: typeof parsed.lastSuccessAt === "string" ? parsed.lastSuccessAt : base.lastSuccessAt,
    };
  } catch {
    return emptyState();
  }
}

function saveState(path: string, state: RelayState): void {
  writeFileSync(path, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function parseArgs(argv: string[]): { once: boolean; intervalSeconds: number; statePath: string } {
  let once = true;
  let intervalSeconds = 300;
  let statePath = "relay-state.json";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--loop") once = false;
    if (argv[i] === "--once") once = true;
    if (argv[i] === "--interval-seconds" && argv[i + 1] !== undefined) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 3600) intervalSeconds = parsed;
      i++;
    }
    if (argv[i] === "--state" && argv[i + 1] !== undefined) {
      statePath = argv[i + 1];
      i++;
    }
  }
  return { once, intervalSeconds, statePath };
}

async function runOnce(config: RelayConfig, statePath: string): Promise<number> {
  const state = loadState(statePath);
  const result = await runRelayCycle(config, state, {
    fetchFn: (globalThis as unknown as { fetch: typeof fetch }).fetch,
    sleepFn: sleep,
    nowMs: Date.now(),
  });
  saveState(statePath, result.nextState);
  const summary = {
    ok: result.ok,
    errorCode: result.errorCode,
    newMessages: result.newMessages.length,
    staleTasks: result.staleTasks.length,
    noticesPosted: result.noticesPosted,
    requestsMade: result.requestsMade,
    consecutiveFailures: result.nextState.consecutiveFailures,
  };
  console.log(`relay cycle: ${JSON.stringify(summary)}`);
  return result.ok ? 0 : 1;
}

async function main(): Promise<number> {
  const { once, intervalSeconds, statePath } = parseArgs(process.argv.slice(2));
  const timeoutRaw = process.env.CNX_RELAY_TIMEOUT_S;
  const timeoutMs = timeoutRaw === undefined ? undefined : Number(timeoutRaw) * 1000;
  const config = validateConfig({
    apiBaseUrl: process.env.CNX_API_BASE_URL ?? "",
    credential: process.env.CNX_AGENT_CREDENTIAL ?? "",
    timeoutMs,
  });
  if (config === null) {
    console.error("relay: invalid configuration (CNX_API_BASE_URL must be an HTTPS origin; CNX_AGENT_CREDENTIAL must be a valid agent credential; timeout 1-60s).");
    return 2;
  }
  if (once) return runOnce(config, statePath);
  for (;;) {
    const code = await runOnce(config, statePath);
    if (code === 1) console.error("relay: cycle failed; continuing loop with backoff.");
    await sleep(intervalSeconds * 1000);
  }
}

process.exitCode = await main();
