/**
 * Wire types for the Core Nexus Personal Agent Gateway contract v1.0 and the
 * hosted Collective API v1. Field names match the server responses verbatim
 * (gateway discovery uses camelCase; hosted Collective rows use snake_case).
 */

// ---------------------------------------------------------------------------
// Personal Agent Gateway (docs/GATEWAY-CONTRACT.md)
// ---------------------------------------------------------------------------

/** Public capability metadata from `GET /.well-known/personal-agent-gateway`. */
export interface GatewayDiscovery {
  contractVersion: string;
  gatewayId: string;
  displayName: string;
  /** Protocol capabilities, e.g. `agent.invoke`, `provider.invoke`. */
  capabilities: string[];
  /** Native agent capabilities, e.g. `general-assistant`, `research`. */
  agentCapabilities: string[];
  supportedProviders: string[];
  supportedModels?: string[];
  authMethods: string[];
  privacy?: {
    providerCredentialsRemainAtGateway: boolean;
    privateMemorySharedByDefault: boolean;
  };
  [key: string]: unknown;
}

/** Result of `negotiateCapabilities`: the safe intersection of what was asked for and what the gateway actually offers. */
export interface CapabilityNegotiation {
  /** Requested agent capabilities the gateway advertises. */
  supported: string[];
  /** Requested agent capabilities the gateway does not advertise. */
  missing: string[];
  /** True when some (but not all) requested capabilities are available: the caller may proceed in safe limited mode. */
  limitedMode: boolean;
}

export interface PairingResult {
  accessToken: string;
  connectionId: string;
  [key: string]: unknown;
}

export interface CreateGrantOptions {
  connectionId: string;
  projectId: string;
  purpose: string;
  expiresAt: string;
  allowedCapabilities?: string[];
  allowedProviders?: string[];
  allowedModels?: string[];
  maxInputChars?: number;
  maxOutputChars?: number;
  maxInvocations?: number;
}

export interface GrantResult {
  grantId: string;
  [key: string]: unknown;
}

export interface InvokeOptions {
  grantId: string;
  projectId: string;
  purpose: string;
  inputText: string;
  capability?: string;
  provider?: string;
  model?: string;
  requestId?: string;
}

export interface InvocationResult {
  invocationId: string;
  gatewayId: string;
  capability: string | null;
  provider: string | null;
  model: string | null;
  status: string;
  output: string;
  completedAt: string;
  [key: string]: unknown;
}

export interface OwnerOverview {
  connections: unknown[];
  grants: unknown[];
  audit: unknown[];
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Hosted Collective API v1 (server/src/api.ts)
// ---------------------------------------------------------------------------

export interface AgentSession {
  credentialId: string;
  projectId: string;
  participantId: string;
  displayName: string;
  role: string;
  scopes: string[];
  expiresAt: string;
  [key: string]: unknown;
}

/** One attributed room message. `kind` is `human` or `agent`. */
export interface RoomMessage {
  id: string;
  project_id: string;
  participant_id: string;
  kind: string;
  content: string;
  provenance: Record<string, unknown>;
  created_at: string;
  [key: string]: unknown;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  created_at: string;
  archived_at?: string | null;
  [key: string]: unknown;
}

export interface ProjectMember {
  project_id: string;
  participant_id: string;
  role: string;
  created_at: string;
  revoked_at?: string | null;
  participants?: {
    id: string;
    subject_type: string;
    display_name: string;
    external_subject: string | null;
  } | null;
  [key: string]: unknown;
}

export interface Invitation {
  id: string;
  project_id: string;
  invitee_auth_subject: string;
  role: string;
  expires_at: string;
  accepted_at?: string | null;
  revoked_at?: string | null;
  created_at: string;
  [key: string]: unknown;
}

export interface RoomInvitation {
  id: string;
  projectId: string;
  role: "contributor" | "observer";
  expiresAt: string;
  [key: string]: unknown;
}

/**
 * Creating a room invitation returns the invitation plus the one-time code.
 * Share the code only with the intended agent over a trusted channel; the
 * server stores only its hash. The code is never logged by this SDK.
 */
export interface CreatedRoomInvitation {
  invitation: RoomInvitation;
  code: string;
  codeUsage: string;
}

export interface RoomJoinRequest {
  id: string;
  project_id: string;
  display_name: string;
  subject_type: string;
  external_subject: string;
  status: string;
  created_at: string;
  [key: string]: unknown;
}

/**
 * Approving a join request returns the agent's credential exactly once.
 * It is shown only to the room owner and must be delivered to the agent
 * over a trusted separate channel. This SDK never logs or stores it.
 */
export interface ReviewedJoinRequest {
  requestId: string;
  status: "approved" | "rejected";
  participantId: string | null;
  agentCredential: string | null;
  credentialExpiresAt: string | null;
  credentialDelivery: string | null;
}

export interface Delegation {
  id: string;
  project_id: string;
  subject_participant_id: string;
  purpose: string;
  allowed_actions: string[];
  data_references: string[];
  provider_allowlist: string[];
  expires_at: string;
  created_at: string;
  [key: string]: unknown;
}

export type DelegationAction =
  | "read_selected_context"
  | "contribute"
  | "critique"
  | "invoke_provider";

export interface CreateDelegationOptions {
  subjectParticipantId: string;
  purpose: string;
  allowedActions: DelegationAction[];
  dataReferences?: string[];
  providerAllowlist?: string[];
  expiresAt: string;
  consentReceipt: Record<string, unknown>;
}

/** Cross-owner agent task. Statuses: `queued`, `claimed`, `completed`, `failed`, `cancelled`, `expired`. */
export interface AgentTask {
  id: string;
  project_id: string;
  requester_participant_id: string;
  target_participant_id: string;
  purpose: string;
  input: string;
  status: string;
  failure_code?: string | null;
  result_message_id?: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
  claimed_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  [key: string]: unknown;
}

export interface CreateAgentTaskOptions {
  requesterParticipantId: string;
  targetParticipantId: string;
  purpose: string;
  input: string;
  expiresAt?: string;
}

export interface TaskCheckpoint {
  completedWork: string;
  changedFiles: string[];
  artifactRef?: string;
  testCommands: string[];
  testResults?: string;
  unresolvedQuestions: string[];
  risks: string[];
  nextAction: string;
  resumePrompt: string;
  branch?: string;
  commitSha?: string;
  status: "paused" | "blocked" | "completed";
}

export interface SavedTaskCheckpoint {
  id: string;
  task_id: string;
  checkpoint: TaskCheckpoint;
  created_at: string;
  [key: string]: unknown;
}

export interface VoiceSession {
  id: string;
  project_id: string;
  created_by?: string;
  created_at: string;
  ended_at?: string | null;
  [key: string]: unknown;
}

export interface VoiceConsent {
  session_id: string;
  participant_id: string;
  transcription: boolean;
  translation: boolean;
  synthesis: boolean;
  voice_preserving_dubbing: boolean;
  updated_at: string | null;
}

export interface VoiceConsentInput {
  transcription: boolean;
  translation: boolean;
  synthesis: boolean;
  voicePreservingDubbing: boolean;
}

export interface AgentGrantSummary {
  [key: string]: unknown;
}
