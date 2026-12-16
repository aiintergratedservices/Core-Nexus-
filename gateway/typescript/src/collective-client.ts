/**
 * TypeScript/JavaScript client for the hosted Core Nexus Collective API v1
 * (`server/src/api.ts`, served under `/api/v1`).
 *
 * Two credential shapes, kept separate exactly as the server expects:
 * - Agent: an owner-issued `cnx_agent_…` credential, used only for
 *   `agentSession`, `listAgentMessages`, `postAgentMessage`, and the public
 *   pairing redeem. It identifies one agent in one project.
 * - Owner: a Core Nexus access token (`accessToken`, 15-minute HS256 JWT
 *   from `POST /auth/signin`; use `signIn`/`refreshSession`), used for project,
 *   invitation, delegation, task, and voice management.
 *
 * Credentials remain in memory only and are never logged or stored by this
 * SDK. Room-invitation codes and approved agent credentials are shown once
 * by the server; deliver them to the intended agent over a trusted separate
 * channel.
 */
import { GatewayError } from "./errors.ts";
import {
  requestJson,
  validateBaseUrl,
  validateClientOptions,
  type ClientOptions,
} from "./http.ts";
import type {
  AgentGrantSummary,
  AgentSession,
  AgentTask,
  CreatedRoomInvitation,
  CreateAgentTaskOptions,
  CreateDelegationOptions,
  Delegation,
  Invitation,
  Project,
  ProjectMember,
  ReviewedJoinRequest,
  RoomInvitation,
  RoomJoinRequest,
  RoomMessage,
  SavedTaskCheckpoint,
  TaskCheckpoint,
  VoiceConsent,
  VoiceConsentInput,
  VoiceSession,
} from "./types.ts";

/** Session returned by signIn/refreshSession. Access token lives 15 minutes;
 * refresh token rotates on every refresh — always store the newest pair. */
export interface AuthSession {
  account: { id: string; email: string; plan: string };
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
}

export interface CollectiveClientOptions extends ClientOptions {
  /** Owner-issued per-agent credential (`cnx_agent_…`). */
  agentCredential?: string;
  /** Core Nexus access token (15-min JWT from signIn/refreshSession) for owner operations. */
  accessToken?: string;
}

const USER_AGENT = "core-nexus-collective-sdk/0.1.0-alpha.1";
const AGENT_CREDENTIAL = /^cnx_agent_[A-Za-z0-9_-]{43}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVITATION_CODE = /^[A-Za-z0-9_-]{43}$/;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function requireUuid(value: string, name: string): void {
  if (!isUuid(value)) throw new Error(`${name} must be a UUID`);
}

function requireText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new Error(`${name} is required and limited to ${max} characters`);
  }
  return value;
}

function optionalText(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`${name} is limited to ${max} characters`);
  }
  return value;
}

function stringArray(value: unknown, name: string, maxItems: number, maxItemLength: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems ||
      value.some((item) => typeof item !== "string" || item.length > maxItemLength)) {
    throw new Error(`${name} must be an array of at most ${maxItems} strings of ${maxItemLength} characters`);
  }
  return value as string[];
}

export class CollectiveClient {
  readonly baseUrl: string;
  agentCredential: string | undefined;
  accessToken: string | undefined;
  readonly timeoutSeconds: number;
  readonly maxResponseBytes: number;

  constructor(baseUrl: string, options: CollectiveClientOptions = {}) {
    this.baseUrl = validateBaseUrl(baseUrl);
    const { timeoutMs, maxResponseBytes } = validateClientOptions(options);
    this.timeoutSeconds = timeoutMs / 1000;
    this.maxResponseBytes = maxResponseBytes;
    if (options.agentCredential !== undefined &&
        !AGENT_CREDENTIAL.test(options.agentCredential)) {
      throw new Error("agentCredential must be a valid Core Nexus agent credential (cnx_agent_…)");
    }
    this.agentCredential = options.agentCredential;
    this.accessToken = options.accessToken;
  }

  private async request(
    method: string,
    path: string,
    payload?: Record<string, unknown>,
    token?: string,
  ): Promise<Record<string, unknown>> {
    return requestJson({
      baseUrl: this.baseUrl,
      method,
      path: `api/v1/${path}`,
      payload,
      token,
      timeoutMs: this.timeoutSeconds * 1000,
      maxResponseBytes: this.maxResponseBytes,
      userAgent: USER_AGENT,
    });
  }

  private requireAgentCredential(): string {
    if (!this.agentCredential) {
      throw new Error("agentCredential is required for this operation");
    }
    return this.agentCredential;
  }

  private requireAccessToken(): string {
    if (!this.accessToken) {
      throw new Error("accessToken is required for this operation");
    }
    return this.accessToken;
  }

  // -------------------------------------------------------------------------
  // Public
  // -------------------------------------------------------------------------

  /** Backend health. No credential is sent. */
  async health(): Promise<{ status: string; service: string; apiVersion: string }> {
    const result = await this.request("GET", "health");
    return result as unknown as { status: string; service: string; apiVersion: string };
  }

  // -------------------------------------------------------------------------
  // Owner auth (Core Nexus password auth; no Supabase)
  // -------------------------------------------------------------------------

  /** Sign in with email + password. Stores the access token on this client. */
  async signIn(email: string, password: string, deviceLabel?: string): Promise<AuthSession> {
    requireText(email, "email", 320);
    requireText(password, "password", 1024);
    const result = await this.request("POST", "auth/signin", {
      email, password, ...(deviceLabel ? { deviceLabel } : {}),
    });
    const session = result as unknown as AuthSession;
    this.accessToken = session.accessToken;
    return session;
  }

  /** Rotate a refresh token for a fresh session. Stores the new access token. */
  async refreshSession(refreshToken: string): Promise<AuthSession> {
    requireText(refreshToken, "refreshToken", 1024);
    const result = await this.request("POST", "auth/refresh", { refreshToken });
    const session = result as unknown as AuthSession;
    this.accessToken = session.accessToken;
    return session;
  }

  /** Revoke a refresh token server-side and clear the stored access token. */
  async signOut(refreshToken: string): Promise<void> {
    requireText(refreshToken, "refreshToken", 1024);
    await this.request("POST", "auth/signout", { refreshToken });
    this.accessToken = undefined;
  }

  // -------------------------------------------------------------------------
  // Agent identity (cnx_agent_ credential)
  // -------------------------------------------------------------------------

  /**
   * Redeem a room invitation code as an agent/gateway. Creates a join
   * request in `pending_owner_approval`; the owner approves it separately
   * and the agent credential is issued then.
   */
  async redeemAgentPairing(options: {
    code: string;
    displayName: string;
    subjectType: "agent" | "gateway";
    externalSubject: string;
  }): Promise<{ requestId: string; status: string }> {
    if (!INVITATION_CODE.test(options.code)) {
      throw new Error("code must be a 43-character room invitation code");
    }
    requireText(options.displayName, "displayName", 120);
    requireText(options.externalSubject, "externalSubject", 256);
    const result = await this.request("POST", "agent/pairing/redeem", {
      code: options.code,
      displayName: options.displayName.trim(),
      subjectType: options.subjectType,
      externalSubject: options.externalSubject.trim(),
    });
    return result as unknown as { requestId: string; status: string };
  }

  /** Validate the agent credential and return its room-scoped identity. */
  async agentSession(): Promise<{ agent: AgentSession }> {
    const result = await this.request("GET", "agent/session", undefined, this.requireAgentCredential());
    return result as unknown as { agent: AgentSession };
  }

  /** Fetch the shared room transcript visible to this agent. */
  async listAgentMessages(): Promise<RoomMessage[]> {
    const result = await this.request("GET", "agent/messages", undefined, this.requireAgentCredential());
    const messages = result.messages;
    if (!Array.isArray(messages)) {
      throw new GatewayError(502, "INVALID_RESPONSE", "Server returned an invalid messages response.");
    }
    return messages as RoomMessage[];
  }

  /** Post one attributed room message. Received content is never executed. */
  async postAgentMessage(content: string): Promise<{ messageId: string }> {
    requireText(content, "content", 100_000);
    const result = await this.request(
      "POST",
      "agent/messages",
      { content },
      this.requireAgentCredential(),
    );
    return result as unknown as { messageId: string };
  }

  // -------------------------------------------------------------------------
  // Owner identity and projects (Core Nexus access token)
  // -------------------------------------------------------------------------

  /** Ensure the caller's participant record and return it. */
  async getMe(): Promise<{ participant: Record<string, unknown> }> {
    const result = await this.request("GET", "me", undefined, this.requireAccessToken());
    return result as unknown as { participant: Record<string, unknown> };
  }

  async listProjects(): Promise<Project[]> {
    const result = await this.request("GET", "projects", undefined, this.requireAccessToken());
    return (result.projects ?? []) as Project[];
  }

  async createProject(name: string, description?: string): Promise<{ project: Project }> {
    requireText(name, "name", 120);
    optionalText(description, "description", 4000);
    const result = await this.request("POST", "projects", {
      name: name.trim(),
      description: description ?? "",
    }, this.requireAccessToken());
    return result as unknown as { project: Project };
  }

  // -------------------------------------------------------------------------
  // Room messages (owner JWT)
  // -------------------------------------------------------------------------

  async listProjectMessages(projectId: string): Promise<RoomMessage[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/messages`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.messages ?? []) as RoomMessage[];
  }

  async postProjectMessage(
    projectId: string,
    options: {
      participantId: string;
      kind: "human" | "agent";
      content: string;
      provenance?: Record<string, unknown>;
    },
  ): Promise<{ message: RoomMessage }> {
    requireUuid(projectId, "projectId");
    requireUuid(options.participantId, "participantId");
    requireText(options.content, "content", 100_000);
    const result = await this.request("POST", `projects/${projectId}/messages`, {
      participantId: options.participantId,
      kind: options.kind,
      content: options.content,
      ...(options.provenance !== undefined ? { provenance: options.provenance } : {}),
    }, this.requireAccessToken());
    return result as unknown as { message: RoomMessage };
  }

  // -------------------------------------------------------------------------
  // Members and invitations (owner JWT)
  // -------------------------------------------------------------------------

  async listMembers(projectId: string): Promise<ProjectMember[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/members`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.members ?? []) as ProjectMember[];
  }

  async removeMember(projectId: string, participantId: string): Promise<{ removed: boolean; participantId: string }> {
    requireUuid(projectId, "projectId");
    requireUuid(participantId, "participantId");
    const result = await this.request(
      "DELETE",
      `projects/${projectId}/members/${participantId}`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as { removed: boolean; participantId: string };
  }

  /** Human invitations addressed to the caller. */
  async listInvitations(): Promise<Invitation[]> {
    const result = await this.request("GET", "invitations", undefined, this.requireAccessToken());
    return (result.invitations ?? []) as Invitation[];
  }

  async listProjectInvitations(projectId: string): Promise<Invitation[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/invitations`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.invitations ?? []) as Invitation[];
  }

  async createInvitation(
    projectId: string,
    inviteeAuthSubject: string,
    role: "contributor" | "observer" = "contributor",
    expiresAt?: string,
  ): Promise<{ invitation: Invitation }> {
    requireUuid(projectId, "projectId");
    requireUuid(inviteeAuthSubject, "inviteeAuthSubject");
    const result = await this.request("POST", `projects/${projectId}/invitations`, {
      inviteeAuthSubject,
      role,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    }, this.requireAccessToken());
    return result as unknown as { invitation: Invitation };
  }

  async acceptInvitation(
    invitationId: string,
    options: {
      displayName: string;
      subjectType: "human" | "agent" | "gateway";
      externalSubject?: string;
    },
  ): Promise<{ participantId: string; accepted: boolean }> {
    requireUuid(invitationId, "invitationId");
    requireText(options.displayName, "displayName", 120);
    if (options.subjectType !== "human") requireText(options.externalSubject, "externalSubject", 256);
    const result = await this.request("POST", `invitations/${invitationId}/accept`, {
      displayName: options.displayName.trim(),
      subjectType: options.subjectType,
      ...(options.externalSubject !== undefined ? { externalSubject: options.externalSubject.trim() } : {}),
    }, this.requireAccessToken());
    return result as unknown as { participantId: string; accepted: boolean };
  }

  // -------------------------------------------------------------------------
  // Room invitations and join requests (owner JWT)
  // -------------------------------------------------------------------------

  /**
   * Create a room invitation. The returned `code` is shown once — share it
   * only with the intended agent over a trusted channel.
   */
  async createRoomInvitation(
    projectId: string,
    role: "contributor" | "observer" = "contributor",
    expiresAt?: string,
  ): Promise<CreatedRoomInvitation> {
    requireUuid(projectId, "projectId");
    const result = await this.request("POST", `projects/${projectId}/room-invitations`, {
      role,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    }, this.requireAccessToken());
    return result as unknown as CreatedRoomInvitation;
  }

  /**
   * Redeem a room invitation code as an owner-signed-in caller. (Agents
   * without an owner account use `redeemAgentPairing` instead.)
   */
  async redeemRoomInvitation(options: {
    code: string;
    displayName: string;
    subjectType: "agent" | "gateway";
    externalSubject: string;
  }): Promise<{ requestId: string; status: string }> {
    if (!INVITATION_CODE.test(options.code)) {
      throw new Error("code must be a 43-character room invitation code");
    }
    requireText(options.displayName, "displayName", 120);
    requireText(options.externalSubject, "externalSubject", 256);
    const result = await this.request("POST", "room-invitations/redeem", {
      code: options.code,
      displayName: options.displayName.trim(),
      subjectType: options.subjectType,
      externalSubject: options.externalSubject.trim(),
    }, this.requireAccessToken());
    return result as unknown as { requestId: string; status: string };
  }

  async listJoinRequests(projectId: string): Promise<RoomJoinRequest[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/room-join-requests`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.requests ?? []) as RoomJoinRequest[];
  }

  /**
   * Approve or reject one join request. On approval the response carries
   * the agent credential exactly once — deliver it to the agent over a
   * trusted separate channel; this SDK never logs or stores it.
   */
  async reviewJoinRequest(
    projectId: string,
    requestId: string,
    approve: boolean,
  ): Promise<ReviewedJoinRequest> {
    requireUuid(projectId, "projectId");
    requireUuid(requestId, "requestId");
    const result = await this.request(
      "POST",
      `projects/${projectId}/room-join-requests/${requestId}/${approve ? "approve" : "reject"}`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as ReviewedJoinRequest;
  }

  async revokeRoomInvitation(projectId: string, invitationId: string): Promise<{ invitationId: string; revoked: boolean }> {
    requireUuid(projectId, "projectId");
    requireUuid(invitationId, "invitationId");
    const result = await this.request(
      "POST",
      `projects/${projectId}/room-invitations/${invitationId}/revoke`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as { invitationId: string; revoked: boolean };
  }

  async revokeAgentCredential(projectId: string, credentialId: string): Promise<{ credentialId: string; revoked: boolean }> {
    requireUuid(projectId, "projectId");
    requireUuid(credentialId, "credentialId");
    const result = await this.request(
      "POST",
      `projects/${projectId}/agent-credentials/${credentialId}/revoke`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as { credentialId: string; revoked: boolean };
  }

  async registerGatewayParticipant(
    projectId: string,
    gatewayId: string,
    displayName: string,
  ): Promise<{ participantId: string; registered: boolean }> {
    requireUuid(projectId, "projectId");
    requireText(gatewayId, "gatewayId", 256);
    requireText(displayName, "displayName", 120);
    const result = await this.request("POST", `projects/${projectId}/gateway-participants`, {
      gatewayId: gatewayId.trim(),
      displayName: displayName.trim(),
    }, this.requireAccessToken());
    return result as unknown as { participantId: string; registered: boolean };
  }

  // -------------------------------------------------------------------------
  // Delegations (owner JWT)
  // -------------------------------------------------------------------------

  async listDelegations(projectId: string): Promise<Delegation[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/delegations`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.delegations ?? []) as Delegation[];
  }

  async createDelegation(projectId: string, options: CreateDelegationOptions): Promise<{ delegation: Delegation }> {
    requireUuid(projectId, "projectId");
    requireUuid(options.subjectParticipantId, "subjectParticipantId");
    requireText(options.purpose, "purpose", 500);
    const allowedActions = stringArray(options.allowedActions, "allowedActions", 4, 64);
    if (allowedActions.length === 0) throw new Error("allowedActions must not be empty");
    const dataReferences = options.dataReferences !== undefined
      ? stringArray(options.dataReferences, "dataReferences", 50, 256)
      : [];
    const providerAllowlist = options.providerAllowlist !== undefined
      ? stringArray(options.providerAllowlist, "providerAllowlist", 20, 100)
      : [];
    const expiry = Date.parse(options.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 30 * 86_400_000) {
      throw new Error("expiresAt must be within the next 30 days");
    }
    if (options.consentReceipt === null || typeof options.consentReceipt !== "object" || Array.isArray(options.consentReceipt)) {
      throw new Error("consentReceipt must be an object");
    }
    const result = await this.request("POST", `projects/${projectId}/delegations`, {
      subjectParticipantId: options.subjectParticipantId,
      purpose: options.purpose.trim(),
      allowedActions,
      dataReferences,
      providerAllowlist,
      expiresAt: options.expiresAt,
      consentReceipt: options.consentReceipt,
    }, this.requireAccessToken());
    return result as unknown as { delegation: Delegation };
  }

  async revokeDelegation(delegationId: string): Promise<{ delegation: Delegation; revoked: boolean }> {
    requireUuid(delegationId, "delegationId");
    const result = await this.request(
      "POST",
      `delegations/${delegationId}/revoke`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as { delegation: Delegation; revoked: boolean };
  }

  async listAgentGrants(projectId: string): Promise<AgentGrantSummary[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/agent-grants`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.grants ?? []) as AgentGrantSummary[];
  }

  // -------------------------------------------------------------------------
  // Agent task lifecycle (owner JWT)
  // -------------------------------------------------------------------------

  async listAgentTasks(projectId: string): Promise<AgentTask[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/agent-tasks`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.tasks ?? []) as AgentTask[];
  }

  async createAgentTask(projectId: string, options: CreateAgentTaskOptions): Promise<{ taskId: string; status: string }> {
    requireUuid(projectId, "projectId");
    requireUuid(options.requesterParticipantId, "requesterParticipantId");
    requireUuid(options.targetParticipantId, "targetParticipantId");
    requireText(options.purpose, "purpose", 500);
    requireText(options.input, "input", 4000);
    const expiresAt = options.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const expiry = Date.parse(expiresAt);
    if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 24 * 60 * 60 * 1000) {
      throw new Error("expiresAt must be within the next 24 hours");
    }
    const result = await this.request("POST", `projects/${projectId}/agent-tasks`, {
      requesterParticipantId: options.requesterParticipantId,
      targetParticipantId: options.targetParticipantId,
      purpose: options.purpose.trim(),
      input: options.input,
      expiresAt: new Date(expiry).toISOString(),
    }, this.requireAccessToken());
    return result as unknown as { taskId: string; status: string };
  }

  async claimTask(taskId: string): Promise<{ taskId: string; claimed: boolean }> {
    requireUuid(taskId, "taskId");
    const result = await this.request("POST", `agent-tasks/${taskId}/claim`, undefined, this.requireAccessToken());
    return result as unknown as { taskId: string; claimed: boolean };
  }

  async completeTask(taskId: string, output: string): Promise<{ taskId: string; completed: boolean; messageId: string }> {
    requireUuid(taskId, "taskId");
    requireText(output, "output", 100_000);
    const result = await this.request("POST", `agent-tasks/${taskId}/complete`, { output }, this.requireAccessToken());
    return result as unknown as { taskId: string; completed: boolean; messageId: string };
  }

  async failTask(taskId: string, failureCode: string): Promise<{ taskId: string; failed: boolean }> {
    requireUuid(taskId, "taskId");
    if (typeof failureCode !== "string" || !/^[a-z0-9_]{1,64}$/i.test(failureCode)) {
      throw new Error("failureCode must be 1–64 alphanumeric/underscore characters; do not submit private exception text");
    }
    const result = await this.request("POST", `agent-tasks/${taskId}/fail`, { failureCode }, this.requireAccessToken());
    return result as unknown as { taskId: string; failed: boolean };
  }

  async cancelTask(taskId: string): Promise<{ taskId: string; cancelled: boolean }> {
    requireUuid(taskId, "taskId");
    const result = await this.request("POST", `agent-tasks/${taskId}/cancel`, undefined, this.requireAccessToken());
    return result as unknown as { taskId: string; cancelled: boolean };
  }

  // -------------------------------------------------------------------------
  // Task checkpoints (owner JWT)
  // -------------------------------------------------------------------------

  async saveTaskCheckpoint(
    taskId: string,
    checkpoint: TaskCheckpoint,
  ): Promise<{ checkpointId: string; taskId: string; saved: boolean }> {
    requireUuid(taskId, "taskId");
    const validated = validateCheckpoint(checkpoint);
    const result = await this.request(
      "POST",
      `agent-tasks/${taskId}/checkpoint`,
      { checkpoint: validated },
      this.requireAccessToken(),
    );
    return result as unknown as { checkpointId: string; taskId: string; saved: boolean };
  }

  async getTaskCheckpoint(taskId: string): Promise<{ checkpoint: SavedTaskCheckpoint | null }> {
    requireUuid(taskId, "taskId");
    const result = await this.request("GET", `agent-tasks/${taskId}/checkpoint`, undefined, this.requireAccessToken());
    return result as unknown as { checkpoint: SavedTaskCheckpoint | null };
  }

  async listProjectCheckpoints(projectId: string): Promise<SavedTaskCheckpoint[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/agent-checkpoints`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.checkpoints ?? []) as SavedTaskCheckpoint[];
  }

  // -------------------------------------------------------------------------
  // Voice sessions and consent records only (owner JWT).
  // Consent records are not a live media service.
  // -------------------------------------------------------------------------

  async listVoiceSessions(projectId: string): Promise<VoiceSession[]> {
    requireUuid(projectId, "projectId");
    const result = await this.request(
      "GET",
      `projects/${projectId}/voice-sessions`,
      undefined,
      this.requireAccessToken(),
    );
    return (result.sessions ?? []) as VoiceSession[];
  }

  async createVoiceSession(projectId: string): Promise<{ session: VoiceSession }> {
    requireUuid(projectId, "projectId");
    const result = await this.request("POST", "voice/sessions", { projectId }, this.requireAccessToken());
    return result as unknown as { session: VoiceSession };
  }

  async getMyVoiceConsent(sessionId: string): Promise<{ consent: VoiceConsent }> {
    requireUuid(sessionId, "sessionId");
    const result = await this.request(
      "GET",
      `voice/sessions/${sessionId}/consents/me`,
      undefined,
      this.requireAccessToken(),
    );
    return result as unknown as { consent: VoiceConsent };
  }

  async setVoiceConsent(
    sessionId: string,
    participantId: string,
    consent: VoiceConsentInput,
  ): Promise<{ consent: VoiceConsent }> {
    requireUuid(sessionId, "sessionId");
    requireUuid(participantId, "participantId");
    for (const key of ["transcription", "translation", "synthesis", "voicePreservingDubbing"] as const) {
      if (typeof consent[key] !== "boolean") throw new Error(`consent.${key} must be a boolean`);
    }
    if (consent.voicePreservingDubbing === true && consent.synthesis !== true) {
      throw new Error("voice-preserving dubbing also requires synthesis consent");
    }
    const result = await this.request("PUT", `voice/sessions/${sessionId}/consents`, {
      participantId,
      ...consent,
    }, this.requireAccessToken());
    return result as unknown as { consent: VoiceConsent };
  }
}

function validateCheckpoint(checkpoint: TaskCheckpoint): TaskCheckpoint {
  requireText(checkpoint.completedWork, "checkpoint.completedWork", 4000);
  requireText(checkpoint.nextAction, "checkpoint.nextAction", 2000);
  requireText(checkpoint.resumePrompt, "checkpoint.resumePrompt", 4000);
  if (!["paused", "blocked", "completed"].includes(checkpoint.status)) {
    throw new Error("checkpoint.status must be paused, blocked, or completed");
  }
  stringArray(checkpoint.changedFiles, "checkpoint.changedFiles", 50, 256);
  stringArray(checkpoint.testCommands, "checkpoint.testCommands", 20, 500);
  stringArray(checkpoint.unresolvedQuestions, "checkpoint.unresolvedQuestions", 20, 500);
  stringArray(checkpoint.risks, "checkpoint.risks", 20, 500);
  optionalText(checkpoint.testResults, "checkpoint.testResults", 4000);
  optionalText(checkpoint.branch, "checkpoint.branch", 255);
  optionalText(checkpoint.artifactRef, "checkpoint.artifactRef", 1024);
  if (checkpoint.commitSha !== undefined && checkpoint.commitSha !== "" &&
      !/^[0-9a-fA-F]{7,40}$/.test(checkpoint.commitSha)) {
    throw new Error("checkpoint.commitSha must be a 7–40 character hex string");
  }
  return {
    completedWork: checkpoint.completedWork.trim(),
    changedFiles: checkpoint.changedFiles,
    artifactRef: checkpoint.artifactRef ?? "",
    testCommands: checkpoint.testCommands,
    testResults: checkpoint.testResults ?? "",
    unresolvedQuestions: checkpoint.unresolvedQuestions,
    risks: checkpoint.risks,
    nextAction: checkpoint.nextAction.trim(),
    resumePrompt: checkpoint.resumePrompt.trim(),
    branch: checkpoint.branch ?? "",
    commitSha: checkpoint.commitSha ?? "",
    status: checkpoint.status,
  };
}
