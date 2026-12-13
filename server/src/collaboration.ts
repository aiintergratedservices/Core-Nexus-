/**
 * Genuine agent collaboration: peer critique + coordinator synthesis.
 *
 * Pure logic only — no I/O, no database, no network. The hosted API
 * (server/src/api.ts) validates request shapes with the validators here
 * and persists records through owner-checked Supabase RPCs (migration
 * 20261212000400_peer_critique_synthesis.sql). Live multi-agent runs
 * need the deployed backend and real agents; this module is tested
 * locally with mocks.
 *
 * Deliberate rule (blueprint §10, §22): the coordinator never picks the
 * first or most confident answer. There is no confidence field anywhere
 * in these records. A claim becomes "agreed" only through corroboration
 * (support, no opposition, no unresolved challenge) plus evidence.
 * Genuine disagreement is preserved as a contested finding with both
 * positions and their evidence, and unresolved items are handed to a
 * human instead of being forced into a false consensus.
 */

export const MAX_REVISION_ROUNDS = 3;
export const MAX_CLAIMS_PER_CONTRIBUTION = 20;
export const MAX_EVIDENCE_PER_CLAIM = 10;
export const MAX_CRITIQUE_CHALLENGED_CLAIMS = 20;
export const MAX_SYNTHESIS_FINDINGS = 50;
export const MAX_SYNTHESIS_OPEN_QUESTIONS = 20;

export const CRITIQUE_VERDICTS = ["agree", "challenge", "question", "needs_evidence"] as const;
export type CritiqueVerdict = (typeof CRITIQUE_VERDICTS)[number];

export const CLAIM_STANCES = ["supports", "opposes", "uncertain"] as const;
export type ClaimStance = (typeof CLAIM_STANCES)[number];

export const FINDING_STATUSES = ["agreed", "contested", "uncertain", "unsupported"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const SYNTHESIS_ACTIONS = ["approve", "revise", "human_decision"] as const;
export type SynthesisAction = (typeof SYNTHESIS_ACTIONS)[number];

export const SYNTHESIS_STATUSES = ["draft", "pending_approval", "approved", "returned_for_revision"] as const;

export type Evidence = { source: string; note?: string };
export type Claim = { id: string; text: string; stance: ClaimStance; evidence: Evidence[] };
export type Contribution = {
  contributionId: string;
  contributorParticipantId: string;
  content: string;
  claims: Claim[];
};
export type Critique = {
  reviewerParticipantId: string;
  contributionId: string;
  verdict: CritiqueVerdict;
  comment: string;
  challengedClaimIds: string[];
  suggestedRevision?: string;
};
export type DisagreementPosition = {
  participantId: string;
  stance: ClaimStance;
  reason: string;
};
export type SynthesisFinding = {
  claimId: string;
  text: string;
  status: FindingStatus;
  supporting: string[];
  opposing: string[];
  evidence: Evidence[];
  disagreement?: DisagreementPosition[];
};
export type CollaborationSynthesis = {
  findings: SynthesisFinding[];
  openQuestions: string[];
  unresolvedChallenges: string[];
  recommendedAction: SynthesisAction;
  round: number;
};

type JsonRecord = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLAIM_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function stringArray(value: unknown, maxItems: number, maxItemLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => boundedText(item, maxItemLength));
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export function validateEvidence(value: unknown): Evidence | null {
  if (!isRecord(value) || !boundedText(value.source, 1024)) return null;
  if (value.note !== undefined && (typeof value.note !== "string" || value.note.length > 500)) return null;
  return {
    source: (value.source as string).trim(),
    ...(typeof value.note === "string" && value.note.trim().length > 0
      ? { note: (value.note as string).trim() }
      : {})
  };
}

export function validateClaim(value: unknown): Claim | null {
  if (!isRecord(value) || typeof value.id !== "string" || !CLAIM_ID.test(value.id)) return null;
  if (!boundedText(value.text, 2000)) return null;
  if (!CLAIM_STANCES.includes(value.stance as ClaimStance)) return null;
  if (!Array.isArray(value.evidence) || value.evidence.length > MAX_EVIDENCE_PER_CLAIM) return null;
  const evidence: Evidence[] = [];
  for (const item of value.evidence) {
    const parsed = validateEvidence(item);
    if (!parsed) return null;
    evidence.push(parsed);
  }
  return { id: value.id, text: (value.text as string).trim(), stance: value.stance as ClaimStance, evidence };
}

export function validateContribution(value: unknown): Contribution | null {
  if (!isRecord(value) || !uuid(value.contributionId)) return null;
  if (!uuid(value.contributorParticipantId)) return null;
  if (!boundedText(value.content, 20000)) return null;
  if (!Array.isArray(value.claims) || value.claims.length > MAX_CLAIMS_PER_CONTRIBUTION) return null;
  const claims: Claim[] = [];
  const seen = new Set<string>();
  for (const item of value.claims) {
    const parsed = validateClaim(item);
    if (!parsed || seen.has(parsed.id)) return null;
    seen.add(parsed.id);
    claims.push(parsed);
  }
  return {
    contributionId: value.contributionId as string,
    contributorParticipantId: value.contributorParticipantId as string,
    content: (value.content as string).trim(),
    claims
  };
}

export function validateCritique(value: unknown): Critique | null {
  if (!isRecord(value) || !uuid(value.reviewerParticipantId)) return null;
  if (!uuid(value.contributionId)) return null;
  if (!CRITIQUE_VERDICTS.includes(value.verdict as CritiqueVerdict)) return null;
  if (!boundedText(value.comment, 4000)) return null;
  if (!stringArray(value.challengedClaimIds, MAX_CRITIQUE_CHALLENGED_CLAIMS, 64)) return null;
  if (value.challengedClaimIds.length === 0 &&
      (value.verdict === "challenge" || value.verdict === "needs_evidence")) {
    return null;
  }
  if (value.suggestedRevision !== undefined &&
      (typeof value.suggestedRevision !== "string" || value.suggestedRevision.length > 4000)) return null;
  return {
    reviewerParticipantId: value.reviewerParticipantId as string,
    contributionId: value.contributionId as string,
    verdict: value.verdict as CritiqueVerdict,
    comment: (value.comment as string).trim(),
    challengedClaimIds: (value.challengedClaimIds as string[]).map((id) => id.trim()),
    ...(typeof value.suggestedRevision === "string" && value.suggestedRevision.trim().length > 0
      ? { suggestedRevision: value.suggestedRevision.trim() }
      : {})
  };
}

export function validateCollaborationSynthesis(value: unknown): CollaborationSynthesis | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.findings) || value.findings.length > MAX_SYNTHESIS_FINDINGS) return null;
  if (!stringArray(value.openQuestions, MAX_SYNTHESIS_OPEN_QUESTIONS, 500)) return null;
  if (!stringArray(value.unresolvedChallenges, MAX_SYNTHESIS_OPEN_QUESTIONS, 500)) return null;
  if (!SYNTHESIS_ACTIONS.includes(value.recommendedAction as SynthesisAction)) return null;
  if (typeof value.round !== "number" || !Number.isInteger(value.round) ||
      value.round < 1 || value.round > MAX_REVISION_ROUNDS) return null;
  const findings: SynthesisFinding[] = [];
  const seen = new Set<string>();
  for (const item of value.findings) {
    if (!isRecord(item) || typeof item.claimId !== "string" || !CLAIM_ID.test(item.claimId)) return null;
    if (seen.has(item.claimId) || !boundedText(item.text, 2000)) return null;
    if (!FINDING_STATUSES.includes(item.status as FindingStatus)) return null;
    if (!Array.isArray(item.supporting) || !Array.isArray(item.opposing) ||
        !item.supporting.every(uuid) || !item.opposing.every(uuid)) return null;
    if (!Array.isArray(item.evidence) || item.evidence.length > MAX_EVIDENCE_PER_CLAIM) return null;
    const evidence: Evidence[] = [];
    for (const entry of item.evidence) {
      const parsed = validateEvidence(entry);
      if (!parsed) return null;
      evidence.push(parsed);
    }
    let disagreement: DisagreementPosition[] | undefined;
    if (item.disagreement !== undefined) {
      if (!Array.isArray(item.disagreement) || item.disagreement.length === 0 ||
          item.disagreement.length > 20) return null;
      disagreement = [];
      for (const position of item.disagreement) {
        if (!isRecord(position) || !uuid(position.participantId) ||
            !CLAIM_STANCES.includes(position.stance as ClaimStance) ||
            !boundedText(position.reason, 2000)) return null;
        disagreement.push({
          participantId: position.participantId as string,
          stance: position.stance as ClaimStance,
          reason: (position.reason as string).trim()
        });
      }
    }
    seen.add(item.claimId);
    findings.push({
      claimId: item.claimId,
      text: (item.text as string).trim(),
      status: item.status as FindingStatus,
      supporting: unique(item.supporting as string[]),
      opposing: unique(item.opposing as string[]),
      evidence,
      ...(disagreement ? { disagreement } : {})
    });
  }
  return {
    findings,
    openQuestions: (value.openQuestions as string[]).map((q) => q.trim()),
    unresolvedChallenges: (value.unresolvedChallenges as string[]).map((c) => c.trim()),
    recommendedAction: value.recommendedAction as SynthesisAction,
    round: value.round
  };
}

/**
 * Assign peer reviewers to contributions, round-robin. A contributor
 * never reviews their own contribution. Returns an empty list when
 * fewer than two participants exist, because there is nobody to review.
 */
export function planReviewAssignments(
  contributions: Contribution[],
  reviewerParticipantIds: string[]
): Array<{ contributionId: string; reviewerParticipantId: string }> {
  const reviewers = unique(reviewerParticipantIds.filter(uuid));
  if (reviewers.length < 2 || contributions.length === 0) return [];
  const assignments: Array<{ contributionId: string; reviewerParticipantId: string }> = [];
  let cursor = 0;
  for (const contribution of contributions) {
    const eligible = reviewers.filter((id) => id !== contribution.contributorParticipantId);
    if (eligible.length === 0) continue;
    const reviewer = eligible[cursor % eligible.length];
    cursor += 1;
    assignments.push({ contributionId: contribution.contributionId, reviewerParticipantId: reviewer });
  }
  return assignments;
}

type ClaimAggregate = {
  claimId: string;
  text: string;
  supporting: string[];
  opposing: string[];
  uncertain: string[];
  evidence: Evidence[];
  challengedBy: Array<{ reviewerParticipantId: string; comment: string; verdict: CritiqueVerdict }>;
  needsEvidence: boolean;
};

export type RoundAnalysis = {
  findings: SynthesisFinding[];
  unresolvedChallenges: string[];
  openQuestions: string[];
  needsRevision: boolean;
};

/**
 * Apply critiques to contributions and classify every claim. A claim is
 * agreed only when it has support, no opposition, and no unresolved
 * challenge. Opposition or an unanswered challenge makes it contested;
 * an unanswered evidence challenge, or an uncertain stance with no
 * corroboration, makes it uncertain/unsupported. Nothing here ranks
 * claims by order or confidence — disagreement is preserved, not
 * resolved by picking a side.
 */
export function analyzeRound(contributions: Contribution[], critiques: Critique[]): RoundAnalysis {
  const aggregates = new Map<string, ClaimAggregate>();
  for (const contribution of contributions) {
    for (const claim of contribution.claims) {
      let aggregate = aggregates.get(claim.id);
      if (!aggregate) {
        aggregate = {
          claimId: claim.id, text: claim.text,
          supporting: [], opposing: [], uncertain: [],
          evidence: [], challengedBy: [], needsEvidence: false
        };
        aggregates.set(claim.id, aggregate);
      }
      if (claim.stance === "supports") aggregate.supporting.push(contribution.contributorParticipantId);
      else if (claim.stance === "opposes") aggregate.opposing.push(contribution.contributorParticipantId);
      else aggregate.uncertain.push(contribution.contributorParticipantId);
      aggregate.evidence.push(...claim.evidence);
    }
  }

  const openQuestions: string[] = [];
  const unresolvedChallenges: string[] = [];
  for (const critique of critiques) {
    if (critique.verdict === "question") {
      openQuestions.push(critique.comment);
      continue;
    }
    for (const claimId of critique.challengedClaimIds) {
      const aggregate = aggregates.get(claimId);
      if (!aggregate) continue;
      aggregate.challengedBy.push({
        reviewerParticipantId: critique.reviewerParticipantId,
        comment: critique.comment,
        verdict: critique.verdict
      });
      if (critique.verdict === "needs_evidence") aggregate.needsEvidence = true;
    }
  }

  const findings: SynthesisFinding[] = [];
  for (const aggregate of aggregates.values()) {
    const supporting = unique(aggregate.supporting);
    const opposing = unique(aggregate.opposing);
    const hasChallenge = aggregate.challengedBy.length > 0;
    let status: FindingStatus;
    if (opposing.length > 0 || hasChallenge) {
      status = "contested";
      for (const challenge of aggregate.challengedBy) {
        unresolvedChallenges.push(
          `${aggregate.claimId}: challenged by ${challenge.reviewerParticipantId} — ${challenge.comment}`
        );
      }
    } else if (aggregate.needsEvidence || aggregate.evidence.length === 0) {
      status = aggregate.evidence.length === 0 ? "unsupported" : "uncertain";
    } else if (aggregate.uncertain.length > 0 && supporting.length === 0) {
      status = "uncertain";
    } else {
      status = "agreed";
    }
    const disagreement: DisagreementPosition[] | undefined =
      status === "contested"
        ? [
            ...supporting.map((participantId) => ({
              participantId, stance: "supports" as ClaimStance,
              reason: "Supports this claim in their contribution."
            })),
            ...opposing.map((participantId) => ({
              participantId, stance: "opposes" as ClaimStance,
              reason: "Opposes this claim in their contribution."
            })),
            ...aggregate.challengedBy.map((challenge) => ({
              participantId: challenge.reviewerParticipantId,
              stance: "uncertain" as ClaimStance,
              reason: `Challenged this claim (${challenge.verdict}): ${challenge.comment}`
            }))
          ]
        : undefined;
    findings.push({
      claimId: aggregate.claimId,
      text: aggregate.text,
      status,
      supporting,
      opposing,
      evidence: aggregate.evidence,
      ...(disagreement ? { disagreement } : {})
    });
  }

  return {
    findings,
    unresolvedChallenges: unique(unresolvedChallenges),
    openQuestions,
    // Opposition is itself unresolved disagreement, even when no critique
    // was filed: a contested finding must never synthesize as "approve".
    needsRevision:
      unresolvedChallenges.length > 0 ||
      openQuestions.length > 0 ||
      findings.some((finding) => finding.status === "contested")
  };
}

/**
 * Build the synthesis payload for one round. `revise` while unresolved
 * items remain and rounds are left; `human_decision` once the round
 * budget is spent; `approve` only when nothing is unresolved.
 */
export function synthesizeRound(
  contributions: Contribution[],
  critiques: Critique[],
  round: number
): CollaborationSynthesis {
  const safeRound = Math.min(Math.max(Math.floor(round) || 1, 1), MAX_REVISION_ROUNDS);
  const analysis = analyzeRound(contributions, critiques);
  const recommendedAction: SynthesisAction =
    !analysis.needsRevision
      ? "approve"
      : safeRound >= MAX_REVISION_ROUNDS
        ? "human_decision"
        : "revise";
  return {
    findings: analysis.findings,
    openQuestions: analysis.openQuestions,
    unresolvedChallenges: analysis.unresolvedChallenges,
    recommendedAction,
    round: safeRound
  };
}
