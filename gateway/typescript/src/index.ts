/**
 * Core Nexus TypeScript/JavaScript SDK (alpha).
 *
 * Two clients, one shared transport:
 * - `GatewayClient` — the open Personal Agent Gateway contract v1.0
 *   (mirrors the Python SDK in `gateway/python/`).
 * - `CollectiveClient` — the hosted Collective API v1: projects, room
 *   messaging, invitations, delegations, agent task lifecycle, checkpoints,
 *   and voice consent records.
 *
 * Credentials stay with the caller: in memory only, never logged or stored
 * by this SDK.
 */
export { GatewayError, CoreNexusError } from "./errors.ts";
export type { CollectiveError } from "./errors.ts";
export { GatewayClient } from "./gateway-client.ts";
export type { GatewayClientOptions } from "./gateway-client.ts";
export { CollectiveClient } from "./collective-client.ts";
export type { CollectiveClientOptions, AuthSession } from "./collective-client.ts";
export type {
  AgentGrantSummary,
  AgentSession,
  AgentTask,
  CapabilityNegotiation,
  CreateAgentTaskOptions,
  CreateDelegationOptions,
  CreateGrantOptions,
  CreatedRoomInvitation,
  Delegation,
  DelegationAction,
  GatewayDiscovery,
  GrantResult,
  Invitation,
  InvocationResult,
  InvokeOptions,
  OwnerOverview,
  PairingResult,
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
