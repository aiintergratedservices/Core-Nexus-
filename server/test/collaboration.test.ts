import test from "node:test";
import assert from "node:assert/strict";
import { createApiHandler } from "../src/api.js";
import {
  MAX_REVISION_ROUNDS,
  analyzeRound,
  planReviewAssignments,
  synthesizeRound,
  validateCollaborationSynthesis,
  validateContribution,
  validateCritique
} from "../src/collaboration.js";
import type { Contribution, Critique } from "../src/collaboration.js";

const AGENT_A = "33333333-3333-4333-8333-333333333333";
const AGENT_B = "44444444-4444-4444-8444-444444444444";
const AGENT_C = "55555555-5555-4555-8555-555555555555";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const TASK_ID = "66666666-6666-4666-8666-666666666666";
const MESSAGE_A = "77777777-7777-4777-8777-777777777777";
const MESSAGE_B = "88888888-8888-4888-8888-888888888888";

function contribution(id: string, agent: string, claims: Contribution["claims"]): Contribution {
  return { contributionId: id, contributorParticipantId: agent, content: "Contribution text.", claims };
}

function responseRecorder() {
  const state = { status: 200, headers: {} as Record<string, string>, body: undefined as unknown, ended: false };
  const res = {
    setHeader(name: string, value: string) { state.headers[name] = value; return this; },
    status(code: number) { state.status = code; return this; },
    json(value: unknown) { state.body = value; return this; },
    end() { state.ended = true; return this; }
  };
  return { state, res: res as any };
}

function request(method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  return { method, url, headers, body } as any;
}

function ownerHandler(rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>) {
  return createApiHandler({
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "public-anon-key" },
    createClientImpl: (() => ({
      auth: { getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } }, error: null }) },
      rpc: async (name: string, args?: Record<string, unknown>) => {
        if (name === "ensure_core_nexus_owner") return { data: "22222222-2222-4222-8222-222222222222", error: null };
        return rpc(name, args);
      }
    })) as any
  });
}

// --- Pure coordinator logic ---

test("review assignment never assigns a contributor to review their own work", () => {
  const contributions = [
    contribution(MESSAGE_A, AGENT_A, []),
    contribution(MESSAGE_B, AGENT_B, [])
  ];
  const assignments = planReviewAssignments(contributions, [AGENT_A, AGENT_B, AGENT_C]);
  assert.equal(assignments.length, 2);
  for (const assignment of assignments) {
    const contributor = contributions.find((c) => c.contributionId === assignment.contributionId)!;
    assert.notEqual(assignment.reviewerParticipantId, contributor.contributorParticipantId);
  }
});

test("review assignment returns nothing when only one participant exists", () => {
  const assignments = planReviewAssignments(
    [contribution(MESSAGE_A, AGENT_A, [])],
    [AGENT_A]
  );
  assert.deepEqual(assignments, []);
});

test("review assignment spreads reviews round-robin across reviewers", () => {
  const contributions = [
    contribution(MESSAGE_A, AGENT_A, []),
    contribution(MESSAGE_B, AGENT_B, []),
    contribution("99999999-9999-4999-8999-999999999999", AGENT_C, [])
  ];
  const reviewers = planReviewAssignments(contributions, [AGENT_A, AGENT_B, AGENT_C])
    .map((a) => a.reviewerParticipantId);
  assert.equal(new Set(reviewers).size, 3);
});

test("an unchallenged, evidenced, supported claim synthesizes as agreed", () => {
  const contributions = [contribution(MESSAGE_A, AGENT_A, [
    { id: "deadline", text: "The deadline is Friday.", stance: "supports", evidence: [{ source: "project-plan.md" }] }
  ])];
  const synthesis = synthesizeRound(contributions, [], 1);
  assert.equal(synthesis.findings[0].status, "agreed");
  assert.equal(synthesis.recommendedAction, "approve");
  assert.deepEqual(synthesis.unresolvedChallenges, []);
});

test("opposing claims are preserved as contested disagreement, never silently resolved", () => {
  const contributions = [
    contribution(MESSAGE_A, AGENT_A, [
      { id: "budget", text: "The budget covers it.", stance: "supports", evidence: [{ source: "budget.csv" }] }
    ]),
    contribution(MESSAGE_B, AGENT_B, [
      { id: "budget", text: "The budget does not cover it.", stance: "opposes", evidence: [{ source: "budget.csv" }] }
    ])
  ];
  const synthesis = synthesizeRound(contributions, [], 1);
  assert.equal(synthesis.findings[0].status, "contested");
  assert.deepEqual(synthesis.findings[0].supporting, [AGENT_A]);
  assert.deepEqual(synthesis.findings[0].opposing, [AGENT_B]);
  assert.ok(synthesis.findings[0].disagreement && synthesis.findings[0].disagreement.length >= 2);
  assert.equal(synthesis.recommendedAction, "revise");
});

test("the first contribution does not win: a later challenge keeps the claim contested", () => {
  const contributions = [contribution(MESSAGE_A, AGENT_A, [
    { id: "eta", text: "Delivery takes two days.", stance: "supports", evidence: [{ source: "carrier-docs" }] }
  ])];
  const critiques: Critique[] = [{
    reviewerParticipantId: AGENT_B,
    contributionId: MESSAGE_A,
    verdict: "challenge",
    comment: "Carrier docs say three days on this route.",
    challengedClaimIds: ["eta"]
  }];
  const synthesis = synthesizeRound(contributions, critiques, 1);
  assert.equal(synthesis.findings[0].status, "contested");
  assert.equal(synthesis.unresolvedChallenges.length, 1);
  assert.equal(synthesis.recommendedAction, "revise");
});

test("a claim challenged for missing evidence stays unsupported until evidence arrives", () => {
  const contributions = [contribution(MESSAGE_A, AGENT_A, [
    { id: "cost", text: "It costs nothing.", stance: "supports", evidence: [] }
  ])];
  const synthesis = synthesizeRound(contributions, [], 1);
  assert.equal(synthesis.findings[0].status, "unsupported");
  assert.equal(synthesis.recommendedAction, "approve");
});

test("unresolved disagreement after the final round goes to a human, not a forced consensus", () => {
  const contributions = [
    contribution(MESSAGE_A, AGENT_A, [
      { id: "budget", text: "The budget covers it.", stance: "supports", evidence: [{ source: "budget.csv" }] }
    ]),
    contribution(MESSAGE_B, AGENT_B, [
      { id: "budget", text: "The budget does not cover it.", stance: "opposes", evidence: [{ source: "budget.csv" }] }
    ])
  ];
  const synthesis = synthesizeRound(contributions, [], MAX_REVISION_ROUNDS);
  assert.equal(synthesis.findings[0].status, "contested");
  assert.equal(synthesis.recommendedAction, "human_decision");
});

test("open questions from critiques are carried into the synthesis", () => {
  const contributions = [contribution(MESSAGE_A, AGENT_A, [
    { id: "eta", text: "Delivery takes two days.", stance: "supports", evidence: [{ source: "carrier-docs" }] }
  ])];
  const critiques: Critique[] = [{
    reviewerParticipantId: AGENT_B,
    contributionId: MESSAGE_A,
    verdict: "question",
    comment: "Which carrier route was checked?",
    challengedClaimIds: []
  }];
  const analysis = analyzeRound(contributions, critiques);
  assert.deepEqual(analysis.openQuestions, ["Which carrier route was checked?"]);
  assert.equal(analysis.needsRevision, true);
});

test("contribution validation rejects duplicate claim ids and oversized content", () => {
  const valid = contribution(MESSAGE_A, AGENT_A, [
    { id: "eta", text: "Two days.", stance: "supports", evidence: [] }
  ]);
  assert.deepEqual(validateContribution(valid), valid);
  assert.equal(validateContribution({
    ...valid,
    claims: [
      { id: "eta", text: "Two days.", stance: "supports", evidence: [] },
      { id: "eta", text: "Three days.", stance: "opposes", evidence: [] }
    ]
  }), null);
  assert.equal(validateContribution({ ...valid, content: "x".repeat(20001) }), null);
});

test("critique validation requires challenged claims for challenge and needs_evidence verdicts", () => {
  const base = {
    reviewerParticipantId: AGENT_B,
    contributionId: MESSAGE_A,
    comment: "See the docs.",
    challengedClaimIds: ["eta"]
  };
  assert.notEqual(validateCritique({ ...base, verdict: "challenge" }), null);
  assert.equal(validateCritique({ ...base, verdict: "challenge", challengedClaimIds: [] }), null);
  assert.equal(validateCritique({ ...base, verdict: "needs_evidence", challengedClaimIds: [] }), null);
  assert.notEqual(validateCritique({ ...base, verdict: "question", challengedClaimIds: [] }), null);
  assert.equal(validateCritique({ ...base, verdict: "agree", comment: "" }), null);
});

test("synthesis validation bounds findings and requires a matching round", () => {
  const valid = {
    findings: [{
      claimId: "eta", text: "Two days.", status: "agreed",
      supporting: [AGENT_A], opposing: [], evidence: [{ source: "carrier-docs" }]
    }],
    openQuestions: [],
    unresolvedChallenges: [],
    recommendedAction: "approve",
    round: 1
  };
  assert.deepEqual(validateCollaborationSynthesis(valid), valid);
  assert.equal(validateCollaborationSynthesis({ ...valid, round: 4 }), null);
  assert.equal(validateCollaborationSynthesis({ ...valid, recommendedAction: "pick_first" }), null);
  assert.equal(validateCollaborationSynthesis({ ...valid, round: 0 }), null);
});

// --- Hosted API routes (mocked Supabase client) ---

test("POST /projects/:id/collaboration/critiques submits a validated critique through the owner-checked RPC", async () => {
  const critiqueId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let rpcName = "";
  let rpcArgs: any;
  const handler = ownerHandler(async (name, args) => {
    rpcName = name; rpcArgs = args;
    return { data: critiqueId, error: null };
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/collaboration/critiques`,
    { authorization: "Bearer owner-jwt" }, {
      taskId: TASK_ID,
      contributionMessageId: MESSAGE_A,
      reviewerParticipantId: AGENT_B,
      verdict: "challenge",
      comment: "Carrier docs say three days.",
      challengedClaimIds: ["eta"],
      suggestedRevision: "Say three days."
    }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { critiqueId, saved: true });
  assert.equal(rpcName, "submit_core_nexus_peer_critique");
  assert.equal(rpcArgs.p_project_id, PROJECT_ID);
  assert.equal(rpcArgs.p_task_id, TASK_ID);
  assert.equal(rpcArgs.p_verdict, "challenge");
  assert.deepEqual(rpcArgs.p_challenged_claim_ids, ["eta"]);
});

test("POST /projects/:id/collaboration/critiques rejects a challenge with no challenged claims", async () => {
  let rpcCalled = false;
  const handler = ownerHandler(async () => { rpcCalled = true; return { data: null, error: null }; });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/collaboration/critiques`,
    { authorization: "Bearer owner-jwt" }, {
      contributionMessageId: MESSAGE_A,
      reviewerParticipantId: AGENT_B,
      verdict: "challenge",
      comment: "Wrong.",
      challengedClaimIds: []
    }), res);
  assert.equal(state.status, 400);
  assert.equal((state.body as any).error.code, "INVALID_REQUEST");
  assert.equal(rpcCalled, false);
});

test("GET /projects/:id/collaboration/critiques lists critiques scoped to the task", async () => {
  const rows = [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", verdict: "challenge" }];
  let rpcName = "";
  let rpcArgs: any;
  const handler = ownerHandler(async (name, args) => {
    rpcName = name; rpcArgs = args;
    return { data: rows, error: null };
  });
  const { state, res } = responseRecorder();
  await handler(request("GET",
    `/api/v1/projects/${PROJECT_ID}/collaboration/critiques?taskId=${TASK_ID}`,
    { authorization: "Bearer owner-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { critiques: rows });
  assert.equal(rpcName, "list_core_nexus_peer_critiques");
  assert.equal(rpcArgs.p_task_id, TASK_ID);
});

test("POST /projects/:id/collaboration/syntheses saves a validated synthesis for owner approval", async () => {
  const synthesisId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const synthesis = {
    findings: [{
      claimId: "eta", text: "Two days.", status: "contested",
      supporting: [AGENT_A], opposing: [AGENT_B], evidence: [{ source: "carrier-docs" }],
      disagreement: [
        { participantId: AGENT_A, stance: "supports", reason: "Supports this claim in their contribution." },
        { participantId: AGENT_B, stance: "opposes", reason: "Opposes this claim in their contribution." }
      ]
    }],
    openQuestions: [],
    unresolvedChallenges: ["eta: challenged by " + AGENT_B],
    recommendedAction: "revise",
    round: 1
  };
  let rpcName = "";
  let rpcArgs: any;
  const handler = ownerHandler(async (name, args) => {
    rpcName = name; rpcArgs = args;
    return { data: synthesisId, error: null };
  });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/collaboration/syntheses`,
    { authorization: "Bearer owner-jwt" }, {
      taskId: TASK_ID,
      coordinatorParticipantId: AGENT_A,
      round: 1,
      status: "pending_approval",
      synthesis
    }), res);
  assert.equal(state.status, 201);
  assert.deepEqual(state.body, { synthesisId, status: "pending_approval" });
  assert.equal(rpcName, "save_core_nexus_collaboration_synthesis");
  assert.equal(rpcArgs.p_round, 1);
  assert.equal(rpcArgs.p_status, "pending_approval");
});

test("POST /projects/:id/collaboration/syntheses rejects a synthesis whose round does not match", async () => {
  let rpcCalled = false;
  const handler = ownerHandler(async () => { rpcCalled = true; return { data: null, error: null }; });
  const { state, res } = responseRecorder();
  await handler(request("POST", `/api/v1/projects/${PROJECT_ID}/collaboration/syntheses`,
    { authorization: "Bearer owner-jwt" }, {
      coordinatorParticipantId: AGENT_A,
      round: 2,
      status: "pending_approval",
      synthesis: {
        findings: [], openQuestions: [], unresolvedChallenges: [],
        recommendedAction: "approve", round: 1
      }
    }), res);
  assert.equal(state.status, 400);
  assert.equal(rpcCalled, false);
});

test("GET /projects/:id/collaboration/syntheses lists syntheses for the project", async () => {
  const rows = [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", status: "pending_approval" }];
  let rpcName = "";
  const handler = ownerHandler(async (name) => {
    rpcName = name;
    return { data: rows, error: null };
  });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/collaboration/syntheses`,
    { authorization: "Bearer owner-jwt" }), res);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body, { syntheses: rows });
  assert.equal(rpcName, "list_core_nexus_collaboration_syntheses");
});

test("POST /collaboration/syntheses/:id/approve and /return route to the owner review RPC", async () => {
  const synthesisId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const handler = ownerHandler(async (name, args) => {
    calls.push({ name, args });
    return { data: synthesisId, error: null };
  });
  const approve = responseRecorder();
  await handler(request("POST", `/api/v1/collaboration/syntheses/${synthesisId}/approve`,
    { authorization: "Bearer owner-jwt" }, { note: "Accepted." }), approve.res);
  assert.equal(approve.state.status, 200);
  assert.deepEqual(approve.state.body, { synthesisId, status: "approved" });
  const returned = responseRecorder();
  await handler(request("POST", `/api/v1/collaboration/syntheses/${synthesisId}/return`,
    { authorization: "Bearer owner-jwt" }, {}), returned.res);
  assert.equal(returned.state.status, 200);
  assert.deepEqual(returned.state.body, { synthesisId, status: "returned_for_revision" });
  const reviewCalls = calls.filter((c) => c.name === "review_core_nexus_collaboration_synthesis");
  assert.equal(reviewCalls.length, 2);
  assert.equal(reviewCalls[0].args?.p_approve, true);
  assert.equal(reviewCalls[1].args?.p_approve, false);
});

test("collaboration routes reject requests without a bearer token", async () => {
  const handler = ownerHandler(async () => { throw new Error("must not reach the database"); });
  const { state, res } = responseRecorder();
  await handler(request("GET", `/api/v1/projects/${PROJECT_ID}/collaboration/critiques`), res);
  assert.equal(state.status, 401);
  assert.equal((state.body as any).error.code, "AUTH_REQUIRED");
});
