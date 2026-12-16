#!/usr/bin/env node
/**
 * Core Nexus live end-to-end validation runner.
 *
 * Runs the full first-room journey against a REAL deployed backend:
 * smoke tests -> owner bootstrap -> first project (the room) -> invitation
 * -> agent join with an owner-approved credential -> attributed messaging
 * -> task lifecycle -> peer critique -> synthesis -> human approval ->
 * permission/isolation checks with a second owner -> credential revocation.
 *
 * BLOCKED until a deployment exists. Do NOT trigger a Vercel deploy to
 * make this runnable: Vercel Hobby has a 100 deployments/day limit,
 * already exhausted Dec 12, 2026, and no deploy may be attempted without
 * Donny's explicit approval for that specific deploy. If there is no
 * live backend, this script exits non-zero with the step marked `blocked`
 * and says exactly what is needed. See docs/E2E-VALIDATION-RUNBOOK.md.
 *
 * Usage:
 *   CNX_API_URL=https://<preview-origin> \
 *   CNX_OWNER_JWT='<owner-A Supabase JWT>' \
 *   [CNX_OWNER_B_JWT='<second owner JWT>'] \
 *   node scripts/e2e/run-live-e2e.mjs [--smoke-only] [--no-revoke] [--out report.json]
 *
 * The owner JWTs are Supabase Auth session tokens for accounts Donny
 * creates in the app (see the runbook). Pass them via environment only.
 * This script NEVER prints a JWT, invitation code, or agent credential,
 * and NEVER writes one to the report file — the report records only
 * status codes, ids that are not secrets, and pass/fail/skip/blocked.
 * Credentials live in process memory only, for the duration of the run.
 *
 * Node >= 18, standard library only (global fetch). No dependencies.
 */
import { writeFileSync } from "node:fs";

const API_URL = (process.env.CNX_API_URL ?? "").replace(/\/+$/, "");
const OWNER_JWT = process.env.CNX_OWNER_JWT ?? "";
const OWNER_B_JWT = process.env.CNX_OWNER_B_JWT ?? "";
const args = new Set(process.argv.slice(2));
const SMOKE_ONLY = args.has("--smoke-only");
const NO_REVOKE = args.has("--no-revoke");
const outIdx = process.argv.indexOf("--out");
const OUT_PATH = outIdx >= 0 ? process.argv[outIdx + 1] : null;

const startedAt = new Date().toISOString();
const steps = [];
const blockedOn = [];
let failed = false;

function record(id, name, status, expected, actual, detail = "") {
  steps.push({ id, name, status, expected, actual, detail });
  if (status === "fail") failed = true;
  if (status === "blocked") failed = true;
  const mark = { pass: "PASS", fail: "FAIL", skip: "SKIP", blocked: "BLOCKED" }[status];
  console.log(`[${mark}] ${id} ${name} — expected: ${expected}; actual: ${actual}${detail ? ` (${detail})` : ""}`);
}

async function req(path, { method = "GET", token = null, body = null, timeoutMs = 15000 } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "manual"
  });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { _unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: data };
}

const errorCode = (r) => r?.body?.error?.code ?? "(no error code)";

// Redaction guard: fail the run rather than ever leaking a secret.
function assertNoSecretLeak(value, label) {
  const s = JSON.stringify(value ?? "");
  for (const secret of [OWNER_JWT, OWNER_B_JWT]) {
    if (secret && s.includes(secret)) throw new Error(`secret leaked into ${label}`);
  }
}

async function main() {
  console.log(`Core Nexus live E2E — ${startedAt}`);
  console.log(`API base: ${API_URL || "(not set)"} | mode: ${SMOKE_ONLY ? "smoke-only" : "full"} | revoke check: ${NO_REVOKE ? "off" : "on"}`);

  if (!API_URL) {
    record("config", "API base URL configured", "blocked",
      "CNX_API_URL set to a deployed preview origin",
      "CNX_API_URL is empty",
      "No live deployment exists to point at. Blocked on the deploy (Donny-only Vercel action; no deploy may be attempted without his explicit approval for that specific deploy).");
    blockedOn.push("A stable preview deployment of main (or alpha/room-preview) with the dedicated non-production Supabase env vars attached, approved by Donny.");
    return finish();
  }
  if (!SMOKE_ONLY && !OWNER_JWT) {
    record("config", "Owner JWT supplied", "blocked",
      "CNX_OWNER_JWT set (owner account created in the app)",
      "CNX_OWNER_JWT is empty",
      "Full run needs an owner Supabase JWT. See the runbook for the Donny-only steps to obtain one without sharing it.");
    blockedOn.push("Owner account + Supabase JWT (Donny-only, via the app / Supabase Auth sign-in on his own machine).");
    // Still run the smoke tests, which need no credentials.
  }

  // ---- Smoke: the exact checks from handoff §G / blueprint §44. ----
  try {
    const health = await req("/api/v1/health");
    if (health.status === 200 && health.body?.status === "ok") {
      record("smoke-health", "GET /api/v1/health", "pass", "200 {status: ok}", `200 ${JSON.stringify(health.body)}`);
    } else if (health.status === 404 || health.status === 503) {
      record("smoke-health", "GET /api/v1/health", "blocked",
        "200 {status: ok}", `${health.status} ${errorCode(health)}`,
        "Backend not serving the API. Blocked on the deploy.");
      blockedOn.push("Live deployment serving /api/v1/health with the Supabase backend configured.");
      return finish();
    } else {
      record("smoke-health", "GET /api/v1/health", "fail", "200 {status: ok}", `${health.status} ${errorCode(health)}`);
    }
  } catch (e) {
    record("smoke-health", "GET /api/v1/health", "blocked", "200 {status: ok}", `network error: ${e.message}`,
      "API origin unreachable (DNS or deployment missing). Blocked on the deploy / DNS fix.");
    blockedOn.push("Reachable deployment URL (deploy + DNS for the official domain, both Donny-only).");
    return finish();
  }

  for (const path of ["/api/v1/agent/session", "/api/v1/agent/messages"]) {
    const r = await req(path);
    if (r.status === 401) {
      record(`smoke-401-${path.split("/").pop()}`, `GET ${path} without a credential`, "pass",
        "401 AGENT_AUTH_REQUIRED", `401 ${errorCode(r)}`);
    } else if (r.status === 503 && errorCode(r) === "BACKEND_NOT_CONFIGURED") {
      record(`smoke-401-${path.split("/").pop()}`, `GET ${path} without a credential`, "blocked",
        "401 AGENT_AUTH_REQUIRED", `503 BACKEND_NOT_CONFIGURED`,
        "Deployment exists but Supabase env vars are missing. Blocked on attaching the dedicated non-production Supabase variables (Donny/Vercel dashboard).");
      blockedOn.push("Supabase preview env vars attached to the deployment.");
    } else {
      record(`smoke-401-${path.split("/").pop()}`, `GET ${path} without a credential`, "fail",
        "401 (not 404 or 503)", `${r.status} ${errorCode(r)}`);
    }
  }
  if (SMOKE_ONLY || !OWNER_JWT) return finish();

  // ---- Full journey. Every step below needs the live backend. ----
  const agentCreds = []; // {name, credential, participantId} — memory only.
  let projectId = null;
  let ownerParticipantId = null;

  const me = await req("/api/v1/me", { token: OWNER_JWT });
  if (me.status === 200 && me.body?.participant?.id) {
    ownerParticipantId = me.body.participant.id;
    record("owner-bootstrap", "GET /api/v1/me bootstraps owner participant", "pass",
      "200 participant", `200 participant ${ownerParticipantId.slice(0, 8)}…`);
  } else {
    record("owner-bootstrap", "GET /api/v1/me bootstraps owner participant", "fail",
      "200 participant", `${me.status} ${errorCode(me)}`);
    return finish();
  }

  const created = await req("/api/v1/projects", {
    method: "POST", token: OWNER_JWT,
    body: { name: "First live room — E2E validation", description: "Live end-to-end validation run." }
  });
  if (created.status === 201 && created.body?.project?.id) {
    projectId = created.body.project.id;
    record("first-project", "POST /api/v1/projects creates first project (room)", "pass",
      "201 project", `201 project ${projectId.slice(0, 8)}…`);
  } else {
    record("first-project", "POST /api/v1/projects creates first project (room)", "fail",
      "201 project", `${created.status} ${errorCode(created)}`);
    return finish();
  }

  const invite = await req(`/api/v1/projects/${projectId}/room-invitations`, {
    method: "POST", token: OWNER_JWT, body: { role: "contributor" }
  });
  let inviteCode = null;
  if (invite.status === 201 && invite.body?.code) {
    inviteCode = invite.body.code; // memory only — never logged or written out
    record("invitation", "POST room-invitations returns one-time code", "pass",
      "201 + 43-char code", "201 + code received (value not recorded)");
  } else {
    record("invitation", "POST room-invitations returns one-time code", "fail",
      "201 + code", `${invite.status} ${errorCode(invite)}`);
    return finish();
  }

  async function joinAgent(displayName, externalSubject, subjectType = "agent") {
    const redeem = await req("/api/v1/agent/pairing/redeem", {
      method: "POST", body: { code: inviteCode, displayName, subjectType, externalSubject }
    });
    if (redeem.status !== 202) {
      record(`join-${displayName}`, `${displayName} pairing redeem`, "fail",
        "202 pending_owner_approval", `${redeem.status} ${errorCode(redeem)}`);
      return null;
    }
    const requestId = redeem.body.requestId;
    const approve = await req(`/api/v1/projects/${projectId}/room-join-requests/${requestId}/approve`, {
      method: "POST", token: OWNER_JWT
    });
    if (approve.status !== 200 || !approve.body?.agentCredential) {
      record(`join-${displayName}`, `${displayName} owner approval issues credential`, "fail",
        "200 + cnx_agent_ credential", `${approve.status} ${errorCode(approve)}`);
      return null;
    }
    const credential = approve.body.agentCredential; // memory only
    const session = await req("/api/v1/agent/session", { token: credential });
    if (session.status !== 200 || session.body?.agent?.displayName !== displayName) {
      record(`join-${displayName}`, `${displayName} credential session validates`, "fail",
        "200 session with matching displayName", `${session.status} ${errorCode(session)}`);
      return null;
    }
    record(`join-${displayName}`, `${displayName} joins with owner-approved credential`, "pass",
      "202 -> approve -> 200 session", "202 -> approve -> 200 session (credential not recorded)");
    const entry = { name: displayName, credential, participantId: approve.body.participantId };
    agentCreds.push(entry);
    return entry;
  }

  const kortana = await joinAgent("Kortana", "kortana-primary", "gateway");
  if (!kortana) return finish();
  const gemini = await joinAgent("Gemini", "gemini-agent-01");
  if (!gemini) return finish();

  const contribution = await req("/api/v1/agent/messages", {
    method: "POST", token: kortana.credential,
    body: { content: "Draft proposal: use the task queue with owner-approved scopes; no provider keys leave the gateway." }
  });
  record("agent-message", "Kortana posts attributed room message", contribution.status === 201 ? "pass" : "fail",
    "201 messageId", `${contribution.status} ${errorCode(contribution)}`);
  if (contribution.status !== 201) return finish();

  // Task lifecycle: create (queued) -> claim -> checkpoint -> complete -> review.
  const task = await req(`/api/v1/projects/${projectId}/agent-tasks`, {
    method: "POST", token: OWNER_JWT,
    body: {
      requesterParticipantId: ownerParticipantId,
      targetParticipantId: kortana.participantId,
      purpose: "Contribute to this shared project",
      input: "Write the draft proposal for the room's first decision."
    }
  });
  let taskId = null;
  if (task.status === 201 && task.body?.taskId) {
    taskId = task.body.taskId;
    record("task-create", "Owner creates agent task (queued)", "pass", "201 queued", "201 queued");
  } else {
    record("task-create", "Owner creates agent task (queued)", "fail", "201 queued", `${task.status} ${errorCode(task)}`);
    return finish();
  }
  const earlyComplete = await req(`/api/v1/agent-tasks/${taskId}/complete`, {
    method: "POST", token: OWNER_JWT, body: { output: "Too early." }
  });
  record("task-order", "Complete before claim is rejected", earlyComplete.status === 409 ? "pass" : "fail",
    "409", `${earlyComplete.status} ${errorCode(earlyComplete)}`);

  const claim = await req(`/api/v1/agent-tasks/${taskId}/claim`, { method: "POST", token: OWNER_JWT });
  record("task-claim", "Owner claims task on the agent's behalf (accepted)", claim.status === 200 ? "pass" : "fail",
    "200 claimed", `${claim.status} ${errorCode(claim)}`);
  if (claim.status !== 200) return finish();

  const checkpoint = await req(`/api/v1/agent-tasks/${taskId}/checkpoint`, {
    method: "POST", token: OWNER_JWT,
    body: {
      checkpoint: {
        completedWork: "Drafted the proposal and its scope checks.", changedFiles: [],
        artifactRef: "", testCommands: ["npm run test:api"], testResults: "Live run.",
        unresolvedQuestions: [], risks: [], nextAction: "Submit the draft for peer critique.",
        resumePrompt: "Resume the proposal task from the saved checkpoint.",
        branch: "", commitSha: "", status: "paused"
      }
    }
  });
  record("task-checkpoint", "Checkpoint saved for claimed task", checkpoint.status === 201 ? "pass" : "fail",
    "201 checkpoint", `${checkpoint.status} ${errorCode(checkpoint)}`);

  const complete = await req(`/api/v1/agent-tasks/${taskId}/complete`, {
    method: "POST", token: OWNER_JWT,
    body: { output: "Proposal submitted: task queue with owner-approved scopes; evidence attached in the room transcript." }
  });
  record("task-complete", "Task completes with attributed result message", complete.status === 200 ? "pass" : "fail",
    "200 completed + messageId", `${complete.status} ${errorCode(complete)}`);
  if (complete.status !== 200) return finish();

  // Peer critique (second agent) -> synthesis + human approval (owner).
  const critique = await req("/api/v1/agent/messages", {
    method: "POST", token: gemini.credential,
    body: { content: "Critique of Kortana's proposal: scope wording is sound, but the draft should state explicitly that provider keys never leave the gateway. Otherwise I agree." }
  });
  record("peer-critique", "Second agent posts attributed critique", critique.status === 201 ? "pass" : "fail",
    "201 message", `${critique.status} ${errorCode(critique)}`);

  const synthesis = await req(`/api/v1/projects/${projectId}/messages`, {
    method: "POST", token: OWNER_JWT,
    body: {
      participantId: ownerParticipantId, kind: "human",
      content: "Synthesis: adopt Kortana's proposal with Gemini's amendment — state explicitly that provider keys never leave the gateway.",
      provenance: { kind: "synthesis", decision: "adopt-with-amendment" }
    }
  });
  record("synthesis", "Owner posts synthesis message", synthesis.status === 201 ? "pass" : "fail",
    "201 message", `${synthesis.status} ${errorCode(synthesis)}`);

  const approval = await req(`/api/v1/projects/${projectId}/messages`, {
    method: "POST", token: OWNER_JWT,
    body: {
      participantId: ownerParticipantId, kind: "human",
      content: "Approved: the amended proposal is the room's first decision.",
      provenance: { kind: "approval", decision: "approved", taskId }
    }
  });
  record("human-approval", "Owner posts approval message", approval.status === 201 ? "pass" : "fail",
    "201 message", `${approval.status} ${errorCode(approval)}`);

  const transcript = await req(`/api/v1/projects/${projectId}/messages`, { token: OWNER_JWT });
  if (transcript.status === 200 && Array.isArray(transcript.body?.messages)) {
    const msgs = transcript.body.messages;
    const authors = new Set(msgs.map((m) => m.participant_id));
    const ok = msgs.length >= 5 && authors.has(kortana.participantId) &&
      authors.has(gemini.participantId) && authors.has(ownerParticipantId) &&
      msgs.some((m) => String(m.content).includes("Critique of Kortana")) &&
      msgs.some((m) => String(m.content).startsWith("Synthesis:")) &&
      msgs.some((m) => String(m.content).startsWith("Approved:"));
    record("transcript", "Room transcript shows attributed contribution, critique, synthesis, approval",
      ok ? "pass" : "fail", ">=5 messages, 3 distinct authors, critique+synthesis+approval present",
      `${msgs.length} messages, ${authors.size} distinct authors`);
  } else {
    record("transcript", "Room transcript readable by owner", "fail",
      "200 messages array", `${transcript.status} ${errorCode(transcript)}`);
  }

  // Isolation: second owner must not see or write to the first owner's room.
  if (!OWNER_B_JWT) {
    record("isolation", "Second owner cannot access first owner's data", "skip",
      "owner B JWT present", "CNX_OWNER_B_JWT not set",
      "Needs a second owner account (Donny-only). Run again with CNX_OWNER_B_JWT set.");
    blockedOn.push("Second owner account + JWT for the live isolation check (Donny-only).");
  } else {
    const projectsB = await req("/api/v1/projects", { token: OWNER_B_JWT });
    const seesProject = Array.isArray(projectsB.body?.projects) &&
      projectsB.body.projects.some((p) => p.id === projectId);
    const transcriptB = await req(`/api/v1/projects/${projectId}/messages`, { token: OWNER_B_JWT });
    const emptyTranscript = transcriptB.status === 200 && Array.isArray(transcriptB.body?.messages) &&
      transcriptB.body.messages.length === 0;
    const forbiddenTranscript = transcriptB.status === 403;
    const meB = await req("/api/v1/me", { token: OWNER_B_JWT });
    const writeB = meB.status === 200
      ? await req(`/api/v1/projects/${projectId}/messages`, {
          method: "POST", token: OWNER_B_JWT,
          body: { participantId: meB.body.participant.id, kind: "human", content: "I should not be able to write here." }
        })
      : { status: 0, body: null };
    const isolated = projectsB.status === 200 && !seesProject &&
      (emptyTranscript || forbiddenTranscript) && writeB.status === 403;
    record("isolation", "Second owner cannot access first owner's data", isolated ? "pass" : "fail",
      "B's project list excludes A's project; B reads empty/403 transcript; B write -> 403",
      `list:${projectsB.status} seesProject:${seesProject} transcript:${transcriptB.status} write:${writeB.status}`);
  }

  // Revocation: revoke the second agent's credential; its session must die.
  if (!NO_REVOKE && gemini) {
    const session = await req("/api/v1/agent/session", { token: gemini.credential });
    const credId = session.body?.agent?.credentialId;
    if (credId) {
      const revoke = await req(`/api/v1/projects/${projectId}/agent-credentials/${credId}/revoke`, {
        method: "POST", token: OWNER_JWT
      });
      const dead = await req("/api/v1/agent/session", { token: gemini.credential });
      const ok = revoke.status === 200 && dead.status === 401;
      record("revocation", "Revoked credential no longer validates", ok ? "pass" : "fail",
        "revoke 200 then session 401", `revoke:${revoke.status} session-after:${dead.status}`);
    } else {
      record("revocation", "Revoked credential no longer validates", "skip",
        "credential id from session", "session did not return a credential id");
    }
  }

  return finish();
}

function finish() {
  const finishedAt = new Date().toISOString();
  const summary = {
    pass: steps.filter((s) => s.status === "pass").length,
    fail: steps.filter((s) => s.status === "fail").length,
    skip: steps.filter((s) => s.status === "skip").length,
    blocked: steps.filter((s) => s.status === "blocked").length
  };
  const report = {
    suite: "core-nexus-live-e2e",
    apiBaseUrl: API_URL || null,
    mode: SMOKE_ONLY ? "smoke-only" : "full",
    startedAt, finishedAt, summary, steps,
    blockedOn: [...new Set(blockedOn)],
    secretsRecorded: false,
    verdict: failed
      ? (summary.blocked > 0 ? "BLOCKED — live run pending deployment/owner steps (see blockedOn)" : "FAILED — see failing steps")
      : "PASSED"
  };
  if (OUT_PATH) {
    assertNoSecretLeak(report, "report");
    writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
    console.log(`Report written to ${OUT_PATH} (no secrets recorded).`);
  }
  console.log(`Verdict: ${report.verdict} — ${summary.pass} pass, ${summary.fail} fail, ${summary.skip} skip, ${summary.blocked} blocked.`);
  if (report.blockedOn.length) {
    console.log("Blocked on:");
    for (const b of report.blockedOn) console.log(`  - ${b}`);
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(`Runner crashed: ${e.message}`);
  process.exitCode = 2;
});
