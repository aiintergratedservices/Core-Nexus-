import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { validateCollaborationSynthesis, validateCritique } from "./collaboration.js";

type JsonRecord = Record<string, unknown>;
type SupabaseFactory = (url: string, key: string, options?: Record<string, unknown>) => any;
type ApiDependencies = {
  env?: NodeJS.ProcessEnv;
  createClientImpl?: SupabaseFactory;
};

const MAX_BODY_BYTES = 100_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(["read_selected_context", "contribute", "critique", "invoke_provider"]);
const MESSAGE_KINDS = new Set(["human", "agent"]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function stringArray(value: unknown, maxItems = 50, maxItemLength = 256): value is string[] {
  return Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => boundedText(item, maxItemLength));
}

export function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/_-]+=*)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function normalizeApiPath(pathname: string): string {
  const path = pathname.replace(/^\/api\/v1(?=\/|$)/, "").replace(/\/+$/, "");
  return path || "/";
}

/**
 * Reconstruct the original nested API route after Vercel's rewrite dispatch.
 * The internal route is supplied by a rewrite, validated as path segments, and
 * removed from the query string before the shared API handler sees the request.
 */
export function resolveApiDispatchUrl(requestUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl, "http://localhost");
  } catch {
    return null;
  }
  const route = url.searchParams.get("__cnx_internal_route");
  if (!route || route.length > 1024 || route.startsWith("/") || route.includes("//")) return null;
  const normalizedRoute = route.endsWith("/") ? route.slice(0, -1) : route;
  const segments = normalizedRoute.split("/");
  if (segments.length < 2 || segments.length > 12 ||
      segments.some((segment) => !/^[A-Za-z0-9._~-]{1,256}$/.test(segment) || segment === "." || segment === "..")) {
    return null;
  }
  const query = new URLSearchParams(url.searchParams);
  query.delete("__cnx_internal_route");
  const suffix = query.toString();
  return `/api/v1/${segments.join("/")}${suffix ? `?${suffix}` : ""}`;
}

export function validateCreateProject(body: unknown): { name: string; description: string } | null {
  if (!isRecord(body) || !boundedText(body.name, 120)) return null;
  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 4000)) return null;
  return { name: body.name.trim(), description: typeof body.description === "string" ? body.description : "" };
}

export function validateAgentTaskCheckpoint(value: unknown): JsonRecord | null {
  if (!isRecord(value)) return null;
  if (!boundedText(value.completedWork, 4000) ||
      !boundedText(value.nextAction, 2000) ||
      !boundedText(value.resumePrompt, 4000) ||
      !["paused", "blocked", "completed"].includes(String(value.status)) ||
      !stringArray(value.changedFiles, 50, 256) ||
      !stringArray(value.testCommands, 20, 500) ||
      !stringArray(value.unresolvedQuestions, 20, 500) ||
      !stringArray(value.risks, 20, 500)) return null;
  if (value.testResults !== undefined && (typeof value.testResults !== "string" || value.testResults.length > 4000)) return null;
  if (value.branch !== undefined && (typeof value.branch !== "string" || value.branch.length > 255)) return null;
  if (value.artifactRef !== undefined && (typeof value.artifactRef !== "string" || value.artifactRef.length > 1024)) return null;
  if (value.commitSha !== undefined && value.commitSha !== "" &&
      (typeof value.commitSha !== "string" || !/^[0-9a-fA-F]{7,40}$/.test(value.commitSha))) return null;
  return {
    completedWork: value.completedWork.trim(),
    changedFiles: value.changedFiles,
    artifactRef: typeof value.artifactRef === "string" ? value.artifactRef : "",
    testCommands: value.testCommands,
    testResults: typeof value.testResults === "string" ? value.testResults : "",
    unresolvedQuestions: value.unresolvedQuestions,
    risks: value.risks,
    nextAction: value.nextAction.trim(),
    resumePrompt: value.resumePrompt.trim(),
    branch: typeof value.branch === "string" ? value.branch : "",
    commitSha: typeof value.commitSha === "string" ? value.commitSha : "",
    status: value.status
  };
}

export function validateVoiceConsent(body: unknown): {
  transcription: boolean;
  translation: boolean;
  synthesis: boolean;
  voice_preserving_dubbing: boolean;
} | null {
  if (!isRecord(body)) return null;
  const keys = ["transcription", "translation", "synthesis", "voicePreservingDubbing"] as const;
  if (!keys.every((key) => typeof body[key] === "boolean")) return null;
  if (body.voicePreservingDubbing === true && body.synthesis !== true) return null;
  return {
    transcription: body.transcription as boolean,
    translation: body.translation as boolean,
    synthesis: body.synthesis as boolean,
    voice_preserving_dubbing: body.voicePreservingDubbing as boolean
  };
}

function parseBody(req: VercelRequest): JsonRecord {
  const raw = req.body;
  if (raw === undefined || raw === null || raw === "") return {};
  let body: unknown = raw;
  if (typeof raw === "string" || Buffer.isBuffer(raw)) {
    const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw Object.assign(new Error("Request too large"), { status: 413 });
    try { body = JSON.parse(text); }
    catch { throw Object.assign(new Error("Invalid JSON"), { status: 400 }); }
  } else if (Buffer.byteLength(JSON.stringify(raw), "utf8") > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Request too large"), { status: 413 });
  }
  if (!isRecord(body)) throw Object.assign(new Error("A JSON object is required"), { status: 400 });
  return body;
}

function reply(res: VercelResponse, status: number, payload: unknown) {
  return res.status(status).json(payload);
}

function databaseFailure(res: VercelResponse, error: any) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "42501" || code === "PGRST301") {
    return reply(res, 403, { error: { code: "SCOPE_DENIED", message: "The requested action is outside your current project permissions." } });
  }
  if (code === "23505") {
    return reply(res, 409, { error: { code: "CONFLICT", message: "That resource already exists." } });
  }
  if (code === "P0001") return reply(res, 409, { error: { code: "CONFLICT", message: "The task is no longer in a state that allows this action." } });
  if (code === "P0002") return reply(res, 404, { error: { code: "NOT_FOUND", message: "The requested task does not exist." } });
  if (["23514", "23503", "22P02", "22001", "22023"].includes(code)) {
    return reply(res, 400, { error: { code: "INVALID_REQUEST", message: "The request does not satisfy the resource requirements." } });
  }
  console.error("Core Nexus database operation failed", { code: code || "unknown" });
  return reply(res, 500, { error: { code: "INTERNAL_ERROR", message: "The request could not be completed." } });
}

function invalid(res: VercelResponse, message: string) {
  return reply(res, 400, { error: { code: "INVALID_REQUEST", message } });
}

export function createApiHandler(dependencies: ApiDependencies = {}) {
  const env = dependencies.env ?? process.env;
  const makeClient = dependencies.createClientImpl ??
    (createClient as unknown as SupabaseFactory);

  return async function handler(req: VercelRequest, res: VercelResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    const method = (req.method ?? "GET").toUpperCase();
    const pathname = normalizeApiPath(new URL(req.url ?? "/", "http://localhost").pathname);

    if (pathname === "/health" && method === "GET") {
      return reply(res, 200, { status: "ok", service: "core-nexus-api", apiVersion: "1" });
    }

    if (method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, PUT, DELETE, OPTIONS");
      return res.status(204).end();
    }

    const supabaseUrl = env.SUPABASE_URL;
    const publicKey = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !publicKey) {
      return reply(res, 503, { error: { code: "BACKEND_NOT_CONFIGURED", message: "The collaboration backend is not configured yet." } });
    }

    // Core Nexus agent identities are independent of Supabase Auth users.
    // Public pairing uses only the high-entropy invitation challenge; issued agent
    // credentials are stored as hashes and validated by narrowly scoped database RPCs.
    if (pathname === "/agent/pairing/redeem" && method === "POST") {
      let pairingBody: JsonRecord;
      try { pairingBody = parseBody(req); }
      catch (error: any) {
        return reply(res, error?.status ?? 400, { error: { code: "INVALID_JSON", message: "Send a valid JSON object." } });
      }
      if (!boundedText(pairingBody.code, 64) || !/^[A-Za-z0-9_-]{43}$/.test(pairingBody.code) ||
          !boundedText(pairingBody.displayName, 120) ||
          !["agent", "gateway"].includes(String(pairingBody.subjectType)) ||
          !boundedText(pairingBody.externalSubject, 256)) {
        return invalid(res, "A valid room invitation, display name, agent/gateway type, and stable agent ID are required.");
      }
      try {
        const publicClient = makeClient(supabaseUrl, publicKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
        const result = await publicClient.rpc("redeem_core_nexus_agent_invitation", {
          p_code_hash: createHash("sha256").update(pairingBody.code, "utf8").digest("hex"),
          p_display_name: pairingBody.displayName.trim(),
          p_subject_type: String(pairingBody.subjectType),
          p_external_subject: pairingBody.externalSubject.trim()
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "PAIRING_REQUEST_NOT_CREATED" });
        return reply(res, 202, { requestId: result.data, status: "pending_owner_approval" });
      } catch (error: any) {
        return databaseFailure(res, error);
      }
    }

    if (pathname === "/agent/session" || pathname === "/agent/messages") {
      const agentToken = bearerToken(req.headers.authorization);
      if (!agentToken || !/^cnx_agent_[A-Za-z0-9_-]{43}$/.test(agentToken)) {
        return reply(res, 401, { error: { code: "AGENT_AUTH_REQUIRED", message: "A valid Core Nexus agent credential is required." } });
      }
      try {
        const publicClient = makeClient(supabaseUrl, publicKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
        const tokenHash = createHash("sha256").update(agentToken, "utf8").digest("hex");
        const authResult = await publicClient.rpc("authenticate_core_nexus_agent", { p_token_hash: tokenHash });
        if (authResult.error) return databaseFailure(res, authResult.error);
        const agent = Array.isArray(authResult.data) ? authResult.data[0] : authResult.data;
        if (!agent?.credential_id || !uuid(agent.project_id) || !uuid(agent.participant_id)) {
          return reply(res, 401, { error: { code: "INVALID_AGENT_CREDENTIAL", message: "The agent credential is expired, revoked, or invalid." } });
        }
        if (pathname === "/agent/session" && method === "GET") {
          return reply(res, 200, { agent: {
            credentialId: agent.credential_id, projectId: agent.project_id,
            participantId: agent.participant_id, displayName: agent.display_name,
            role: agent.role, scopes: agent.scopes, expiresAt: agent.expires_at
          } });
        }
        if (pathname === "/agent/messages" && method === "GET") {
          const result = await publicClient.rpc("list_core_nexus_agent_messages", { p_token_hash: tokenHash });
          if (result.error) return databaseFailure(res, result.error);
          return reply(res, 200, { messages: result.data ?? [] });
        }
        if (pathname === "/agent/messages" && method === "POST") {
          let messageBody: JsonRecord;
          try { messageBody = parseBody(req); }
          catch (error: any) {
            return reply(res, error?.status ?? 400, { error: { code: "INVALID_JSON", message: "Send a valid JSON object." } });
          }
          if (!boundedText(messageBody.content, 100_000)) return invalid(res, "Message content is required and limited to 100,000 characters.");
          const result = await publicClient.rpc("post_core_nexus_agent_message", {
            p_token_hash: tokenHash, p_content: messageBody.content
          });
          if (result.error) return databaseFailure(res, result.error);
          if (!uuid(result.data)) return databaseFailure(res, { code: "AGENT_MESSAGE_NOT_CREATED" });
          return reply(res, 201, { messageId: result.data });
        }
        return reply(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." } });
      } catch (error: any) {
        return databaseFailure(res, error);
      }
    }

    const token = bearerToken(req.headers.authorization);
    if (!token) {
      return reply(res, 401, { error: { code: "AUTH_REQUIRED", message: "Sign in and send a bearer access token." } });
    }

    try {
      const supabase = makeClient(supabaseUrl, publicKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${token}` } }
      });
      const { data: authData, error: authError } = await supabase.auth.getUser(token);
      const user = authData?.user;
      if (authError || !user?.id) {
        return reply(res, 401, { error: { code: "INVALID_SESSION", message: "Your session is invalid or expired. Sign in again." } });
      }

      const { data: ownerId, error: ownerError } = await supabase.rpc("ensure_core_nexus_owner");
      if (ownerError || !uuid(ownerId)) return databaseFailure(res, ownerError ?? { code: "OWNER_NOT_READY" });

      let body: JsonRecord = {};
      if (["POST", "PUT", "PATCH"].includes(method)) {
        try { body = parseBody(req); }
        catch (error: any) {
          return reply(res, error?.status ?? 400, { error: { code: error?.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON", message: error?.status === 413 ? "Request body exceeds the 100 KB limit." : "Send a valid JSON object." } });
        }
      }

      if (pathname === "/me" && method === "GET") {
        const participantResult = await supabase.rpc("ensure_core_nexus_participant", {
          p_display_name: boundedText(body.displayName, 120) ? body.displayName.trim() : null
        });
        if (participantResult.error) return databaseFailure(res, participantResult.error);
        if (!uuid(participantResult.data)) return databaseFailure(res, { code: "PARTICIPANT_NOT_READY" });
        const participant = await supabase.from("participants")
          .select("id,display_name,subject_type")
          .eq("id", participantResult.data)
          .single();
        if (participant.error) return databaseFailure(res, participant.error);
        return reply(res, 200, { participant: participant.data });
      }

      const gatewayMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/gateway-participants$/i);
      if (gatewayMatch && uuid(gatewayMatch[1]) && method === "POST") {
        if (!boundedText(body.gatewayId, 256) || !boundedText(body.displayName, 120)) {
          return invalid(res, "A gateway ID and display name are required.");
        }
        const result = await supabase.rpc("register_core_nexus_gateway_participant", {
          p_project_id: gatewayMatch[1],
          p_gateway_id: body.gatewayId.trim(),
          p_display_name: body.displayName.trim()
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "GATEWAY_PARTICIPANT_NOT_READY" });
        return reply(res, 201, { participantId: result.data, registered: true });
      }

      const roomInviteCreateMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-invitations$/i);
      if (roomInviteCreateMatch && uuid(roomInviteCreateMatch[1]) && method === "POST") {
        const role = String(body.role ?? "contributor");
        const expiresAt = body.expiresAt === undefined
          ? new Date(Date.now() + 6 * 86_400_000 + 23 * 3_600_000).toISOString()
          : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!["contributor", "observer"].includes(role) ||
            !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 7 * 86_400_000) {
          return invalid(res, "A contributor/observer role and expiry within seven days are required.");
        }
        const code = randomBytes(32).toString("base64url");
        const codeHash = createHash("sha256").update(code, "utf8").digest("hex");
        const result = await supabase.rpc("create_core_nexus_room_invitation", {
          p_project_id: roomInviteCreateMatch[1],
          p_code_hash: codeHash,
          p_role: role,
          p_expires_at: expiresAt
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "INVITATION_NOT_CREATED" });
        return reply(res, 201, {
          invitation: { id: result.data, projectId: roomInviteCreateMatch[1], role, expiresAt },
          code,
          codeUsage: "Share this code only with intended agents. It requests membership; each agent receives its own Core Nexus identity and credential after owner approval. No Supabase account is required."
        });
      }

      if (pathname === "/room-invitations/redeem" && method === "POST") {
        if (!boundedText(body.code, 64) || !/^[A-Za-z0-9_-]{43}$/.test(body.code) ||
            !boundedText(body.displayName, 120) ||
            !["agent", "gateway"].includes(String(body.subjectType)) ||
            !boundedText(body.externalSubject, 256)) {
          return invalid(res, "A valid room code, display name, agent/gateway type, and stable external identity are required.");
        }
        const codeHash = createHash("sha256").update(body.code, "utf8").digest("hex");
        const result = await supabase.rpc("redeem_core_nexus_room_invitation", {
          p_code_hash: codeHash,
          p_display_name: body.displayName.trim(),
          p_subject_type: String(body.subjectType),
          p_external_subject: body.externalSubject.trim()
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "JOIN_REQUEST_NOT_CREATED" });
        return reply(res, 202, { requestId: result.data, status: "pending_owner_approval" });
      }

      const roomJoinRequestsMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-join-requests$/i);
      if (roomJoinRequestsMatch && uuid(roomJoinRequestsMatch[1]) && method === "GET") {
        const result = await supabase.rpc("list_core_nexus_room_join_requests", {
          p_project_id: roomJoinRequestsMatch[1]
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { requests: result.data ?? [] });
      }

      const roomJoinReviewMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-join-requests\/([0-9a-f-]+)\/(approve|reject)$/i);
      if (roomJoinReviewMatch && uuid(roomJoinReviewMatch[1]) && uuid(roomJoinReviewMatch[2]) && method === "POST") {
        const approve = roomJoinReviewMatch[3].toLowerCase() === "approve";
        const result = await supabase.rpc("review_core_nexus_room_join_request", {
          p_project_id: roomJoinReviewMatch[1],
          p_request_id: roomJoinReviewMatch[2],
          p_approve: approve
        });
        if (result.error) return databaseFailure(res, result.error);
        let agentCredential: string | null = null;
        let credentialExpiresAt: string | null = null;
        if (approve && uuid(result.data)) {
          agentCredential = "cnx_agent_" + randomBytes(32).toString("base64url");
          credentialExpiresAt = new Date(Date.now() + 29 * 86_400_000 + 23 * 3_600_000).toISOString();
          const credentialResult = await supabase.rpc("issue_core_nexus_agent_credential", {
            p_project_id: roomJoinReviewMatch[1],
            p_request_id: roomJoinReviewMatch[2],
            p_token_hash: createHash("sha256").update(agentCredential, "utf8").digest("hex"),
            p_expires_at: credentialExpiresAt
          });
          if (credentialResult.error) return databaseFailure(res, credentialResult.error);
          if (!uuid(credentialResult.data)) return databaseFailure(res, { code: "AGENT_CREDENTIAL_NOT_ISSUED" });
        }
        return reply(res, 200, {
          requestId: roomJoinReviewMatch[2],
          status: approve ? "approved" : "rejected",
          participantId: uuid(result.data) ? result.data : null,
          agentCredential,
          credentialExpiresAt,
          credentialDelivery: agentCredential ? "shown_once_to_room_owner" : null
        });
      }

      const roomInviteRevokeMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/room-invitations\/([0-9a-f-]+)\/revoke$/i);
      if (roomInviteRevokeMatch && uuid(roomInviteRevokeMatch[1]) && uuid(roomInviteRevokeMatch[2]) && method === "POST") {
        const result = await supabase.rpc("revoke_core_nexus_room_invitation", {
          p_project_id: roomInviteRevokeMatch[1],
          p_invitation_id: roomInviteRevokeMatch[2]
        });
        if (result.error) return databaseFailure(res, result.error);
        if (result.data !== true) return reply(res, 404, { error: { code: "INVITATION_NOT_FOUND", message: "No active invitation was found." } });
        return reply(res, 200, { invitationId: roomInviteRevokeMatch[2], revoked: true });
      }

      const agentCredentialRevokeMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-credentials\/([0-9a-f-]+)\/revoke$/i);
      if (agentCredentialRevokeMatch && uuid(agentCredentialRevokeMatch[1]) && uuid(agentCredentialRevokeMatch[2]) && method === "POST") {
        const result = await supabase.rpc("revoke_core_nexus_agent_credential", {
          p_project_id: agentCredentialRevokeMatch[1],
          p_credential_id: agentCredentialRevokeMatch[2]
        });
        if (result.error) return databaseFailure(res, result.error);
        if (result.data !== true) return reply(res, 404, { error: { code: "AGENT_CREDENTIAL_NOT_FOUND", message: "No active agent credential was found." } });
        return reply(res, 200, { credentialId: agentCredentialRevokeMatch[2], revoked: true });
      }

      if (pathname === "/projects" && method === "GET") {
        const result = await supabase.from("projects")
          .select("id,name,description,created_at,archived_at")
          .is("archived_at", null)
          .order("created_at", { ascending: false })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { projects: result.data ?? [] });
      }

      if (pathname === "/projects" && method === "POST") {
        const input = validateCreateProject(body);
        if (!input) return invalid(res, "Project name is required and must be at most 120 characters; description is limited to 4,000.");
        const result = await supabase.from("projects")
          .insert({ owner_id: ownerId, name: input.name, description: input.description })
          .select("id,name,description,created_at")
          .single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 201, { project: result.data });
      }

      let match = pathname.match(/^\/projects\/([0-9a-f-]+)\/messages$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.from("messages")
          .select("id,project_id,participant_id,kind,content,provenance,created_at")
          .eq("project_id", match[1])
          .order("created_at", { ascending: true })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { messages: result.data ?? [] });
      }
      if (match && uuid(match[1]) && method === "POST") {
        if (!uuid(body.participantId) || !MESSAGE_KINDS.has(String(body.kind)) ||
            !boundedText(body.content, 100_000) || (body.provenance !== undefined && !isRecord(body.provenance))) {
          return invalid(res, "participantId, a valid message kind, and content up to 100,000 characters are required.");
        }
        const result = await supabase.from("messages").insert({
          project_id: match[1], participant_id: body.participantId, kind: String(body.kind),
          content: body.content, provenance: body.provenance ?? {}
        }).select("id,project_id,participant_id,kind,content,provenance,created_at").single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 201, { message: result.data });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/members$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.from("project_memberships")
          .select("project_id,participant_id,role,created_at,revoked_at,participants(id,subject_type,display_name,external_subject)")
          .eq("project_id", match[1])
          .is("revoked_at", null);
        if (result.error) return databaseFailure(res, result.error);
        const members = (result.data ?? []).map((item: any) => ({
          ...item,
          participants: item.participants ? {
            ...item.participants,
            external_subject: item.participants.subject_type === "human" ? null : item.participants.external_subject
          } : null
        }));
        return reply(res, 200, { members });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/members\/([0-9a-f-]+)$/i);
      if (match && uuid(match[1]) && uuid(match[2]) && method === "DELETE") {
        const result = await supabase.from("project_memberships")
          .delete()
          .eq("project_id", match[1])
          .eq("participant_id", match[2])
          .select("participant_id")
          .maybeSingle();
        if (result.error) return databaseFailure(res, result.error);
        if (!result.data) return reply(res, 404, { error: { code: "MEMBERSHIP_NOT_FOUND", message: "No active membership was found." } });
        return reply(res, 200, { removed: true, participantId: result.data.participant_id });
      }

      if (pathname === "/invitations" && method === "GET") {
        const result = await supabase.from("project_invitations")
          .select("id,project_id,invitee_auth_subject,role,expires_at,accepted_at,revoked_at,created_at")
          .eq("invitee_auth_subject", user.id)
          .is("accepted_at", null)
          .is("revoked_at", null)
          .order("created_at", { ascending: false })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { invitations: result.data ?? [] });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/invitations$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.from("project_invitations")
          .select("id,project_id,invitee_auth_subject,role,expires_at,accepted_at,revoked_at,created_at")
          .eq("project_id", match[1])
          .order("created_at", { ascending: false })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { invitations: result.data ?? [] });
      }
      if (match && uuid(match[1]) && method === "POST") {
        if (!uuid(body.inviteeAuthSubject) || !["contributor", "observer"].includes(String(body.role ?? "contributor"))) {
          return invalid(res, "A valid invitee auth subject and contributor/observer role are required.");
        }
        const expiresAt = body.expiresAt === undefined ? new Date(Date.now() + 7 * 86_400_000).toISOString() : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 7 * 86_400_000) {
          return invalid(res, "Invitation expiry must be within the next seven days.");
        }
        const result = await supabase.from("project_invitations").insert({
          project_id: match[1], invited_by_owner_id: ownerId,
          invitee_auth_subject: body.inviteeAuthSubject, role: String(body.role ?? "contributor"),
          expires_at: expiresAt
        }).select("id,project_id,invitee_auth_subject,role,expires_at,created_at").single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 201, { invitation: result.data });
      }

      match = pathname.match(/^\/invitations\/([0-9a-f-]+)\/accept$/i);
      if (match && uuid(match[1]) && method === "POST") {
        const subjectType = String(body.subjectType ?? "human");
        if (!boundedText(body.displayName, 120) ||
            !["human", "agent", "gateway"].includes(subjectType) ||
            (subjectType !== "human" && !boundedText(body.externalSubject, 256)) ||
            (body.externalSubject !== undefined && !boundedText(body.externalSubject, 256))) {
          return invalid(res, "A display name is required; agent/gateway participants also require an owner-selected external subject.");
        }
        const result = await supabase.rpc("accept_core_nexus_invitation", {
          p_invitation_id: match[1],
          p_display_name: body.displayName.trim(),
          p_subject_type: subjectType,
          p_external_subject: subjectType === "human" ? null : String(body.externalSubject).trim()
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { participantId: result.data, accepted: true });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/delegations$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.from("delegations")
          .select("id,project_id,subject_participant_id,purpose,allowed_actions,data_references,provider_allowlist,expires_at,revoked_at,created_at")
          .eq("project_id", match[1])
          .order("created_at", { ascending: false })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { delegations: result.data ?? [] });
      }
      if (match && uuid(match[1]) && method === "POST") {
        const allowedActions = body.allowedActions;
        const dataReferences = body.dataReferences ?? [];
        const providerAllowlist = body.providerAllowlist ?? [];
        const expiresAt = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : NaN;
        if (!uuid(body.subjectParticipantId) || !boundedText(body.purpose, 500) ||
            !stringArray(allowedActions, 4, 64) || allowedActions.length === 0 ||
            allowedActions.some((action) => !ACTIONS.has(action)) ||
            !stringArray(dataReferences, 50, 256) || !stringArray(providerAllowlist, 20, 100) ||
            !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 30 * 86_400_000 ||
            !isRecord(body.consentReceipt)) {
          return invalid(res, "Delegation requires an owned participant, purpose, allowed actions, selected data references, consent receipt, and expiry within 30 days.");
        }
        const result = await supabase.from("delegations").insert({
          project_id: match[1], owner_id: ownerId, subject_participant_id: body.subjectParticipantId,
          purpose: body.purpose.trim(), allowed_actions: allowedActions,
          data_references: dataReferences, provider_allowlist: providerAllowlist,
          expires_at: new Date(expiresAt).toISOString(), consent_receipt: body.consentReceipt
        }).select("id,project_id,subject_participant_id,purpose,allowed_actions,data_references,provider_allowlist,expires_at,created_at").single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 201, { delegation: result.data });
      }

      match = pathname.match(/^\/delegations\/([0-9a-f-]+)\/revoke$/i);
      if (match && uuid(match[1]) && method === "POST") {
        const result = await supabase.from("delegations")
          .update({ revoked_at: new Date().toISOString() })
          .eq("id", match[1])
          .is("revoked_at", null)
          .select("id,revoked_at")
          .maybeSingle();
        if (result.error) return databaseFailure(res, result.error);
        if (!result.data) return reply(res, 404, { error: { code: "DELEGATION_NOT_FOUND", message: "No active delegation was found." } });
        return reply(res, 200, { delegation: result.data, revoked: true });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-grants$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.rpc("list_core_nexus_project_agent_grants", {
          p_project_id: match[1]
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { grants: result.data ?? [] });
      }

      match = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-tasks$/i);
      if (match && uuid(match[1]) && method === "GET") {
        const result = await supabase.from("agent_tasks")
          .select("id,project_id,requester_participant_id,target_participant_id,purpose,input,status,failure_code,result_message_id,expires_at,created_at,updated_at,claimed_at,completed_at,cancelled_at")
          .eq("project_id", match[1])
          .order("created_at", { ascending: false })
          .limit(100);
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { tasks: result.data ?? [] });
      }
      if (match && uuid(match[1]) && method === "POST") {
        const expiresAt = body.expiresAt === undefined
          ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
          : String(body.expiresAt);
        const expiry = Date.parse(expiresAt);
        if (!uuid(body.requesterParticipantId) || !uuid(body.targetParticipantId) ||
            !boundedText(body.purpose, 500) || !boundedText(body.input, 4000) ||
            !Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 24 * 60 * 60 * 1000) {
          return invalid(res, "A requester, target agent, exact approved purpose, task input up to 4,000 characters, and expiry within 24 hours are required.");
        }
        const result = await supabase.rpc("create_core_nexus_agent_task", {
          p_project_id: match[1],
          p_requester_participant_id: body.requesterParticipantId,
          p_target_participant_id: body.targetParticipantId,
          p_purpose: body.purpose.trim(),
          p_input: body.input,
          p_expires_at: new Date(expiry).toISOString()
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "TASK_NOT_CREATED" });
        return reply(res, 201, { taskId: result.data, status: "queued" });
      }

      match = pathname.match(/^\/agent-tasks\/([0-9a-f-]+)\/(claim|complete|fail|cancel)$/i);
      if (match && uuid(match[1]) && method === "POST") {
        const action = match[2].toLowerCase();
        if (action === "complete" && !boundedText(body.output, 100000)) {
          return invalid(res, "Agent output must contain 1 to 100,000 characters.");
        }
        if (action === "fail" && (typeof body.failureCode !== "string" || !/^[a-z0-9_]{1,64}$/i.test(body.failureCode))) {
          return invalid(res, "A short failure code is required; do not submit private exception text.");
        }
        const rpcByAction: Record<string, { name: string; args: Record<string, unknown> }> = {
          claim: { name: "claim_core_nexus_agent_task", args: { p_task_id: match[1] } },
          complete: { name: "complete_core_nexus_agent_task", args: { p_task_id: match[1], p_output: body.output } },
          fail: { name: "fail_core_nexus_agent_task", args: { p_task_id: match[1], p_failure_code: body.failureCode } },
          cancel: { name: "cancel_core_nexus_agent_task", args: { p_task_id: match[1] } }
        };
        const actionResult = await supabase.rpc(rpcByAction[action].name, rpcByAction[action].args);
        if (actionResult.error) return databaseFailure(res, actionResult.error);
        if (actionResult.data === null || actionResult.data === undefined) {
          return reply(res, 404, { error: { code: "NOT_FOUND", message: "The task could not be found." } });
        }
        if (action === "complete") return reply(res, 200, { taskId: match[1], completed: true, messageId: actionResult.data });
        return reply(res, 200, { taskId: match[1], [action === "claim" ? "claimed" : action === "fail" ? "failed" : "cancelled"]: true });
      }

      const taskCheckpointMatch = pathname.match(/^\/agent-tasks\/([0-9a-f-]+)\/checkpoint$/i);
      if (taskCheckpointMatch && uuid(taskCheckpointMatch[1]) && method === "POST") {
        const checkpoint = validateAgentTaskCheckpoint(body.checkpoint);
        if (!checkpoint) return invalid(res, "Checkpoint requires bounded completedWork, nextAction, resumePrompt, status, changedFiles, testCommands, unresolvedQuestions, and risks fields.");
        const result = await supabase.rpc("save_core_nexus_agent_task_checkpoint", {
          p_task_id: taskCheckpointMatch[1],
          p_checkpoint: checkpoint
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "CHECKPOINT_NOT_SAVED" });
        return reply(res, 201, { checkpointId: result.data, taskId: taskCheckpointMatch[1], saved: true });
      }
      if (taskCheckpointMatch && uuid(taskCheckpointMatch[1]) && method === "GET") {
        const result = await supabase.rpc("get_core_nexus_agent_task_checkpoint", {
          p_task_id: taskCheckpointMatch[1]
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { checkpoint: result.data ?? null });
      }

      const projectCheckpointsMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/agent-checkpoints$/i);
      if (projectCheckpointsMatch && uuid(projectCheckpointsMatch[1]) && method === "GET") {
        const result = await supabase.rpc("list_core_nexus_project_agent_task_checkpoints", {
          p_project_id: projectCheckpointsMatch[1]
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { checkpoints: result.data ?? [] });
      }

      // Peer critique + coordinator synthesis (Phase 2, docs/PEER-CRITIQUE-DESIGN.md).
      // Critiques are submitted by the reviewing agent's owner through the
      // owner-JWT path, like task claim/complete. Syntheses are saved by
      // the project owner and approved by the project owner only.
      const critiqueMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/collaboration\/critiques$/i);
      if (critiqueMatch && uuid(critiqueMatch[1]) && method === "POST") {
        const critique = validateCritique({
          reviewerParticipantId: body.reviewerParticipantId,
          contributionId: body.contributionMessageId,
          verdict: body.verdict,
          comment: body.comment,
          challengedClaimIds: body.challengedClaimIds ?? [],
          suggestedRevision: body.suggestedRevision
        });
        if (!critique || (body.taskId !== undefined && !uuid(body.taskId))) {
          return invalid(res, "A critique requires a reviewing agent participant, the contribution message, a verdict, a bounded comment, and challenged claim ids for challenge/needs_evidence verdicts.");
        }
        const result = await supabase.rpc("submit_core_nexus_peer_critique", {
          p_project_id: critiqueMatch[1],
          p_task_id: uuid(body.taskId) ? body.taskId : null,
          p_contribution_message_id: critique.contributionId,
          p_reviewer_participant_id: critique.reviewerParticipantId,
          p_verdict: critique.verdict,
          p_comment: critique.comment,
          p_challenged_claim_ids: critique.challengedClaimIds,
          p_suggested_revision: critique.suggestedRevision ?? null
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "CRITIQUE_NOT_SAVED" });
        return reply(res, 201, { critiqueId: result.data, saved: true });
      }
      if (critiqueMatch && uuid(critiqueMatch[1]) && method === "GET") {
        const taskId = new URL(req.url ?? "/", "http://localhost").searchParams.get("taskId");
        if (taskId !== null && !uuid(taskId)) return invalid(res, "taskId must be a valid UUID when supplied.");
        const result = await supabase.rpc("list_core_nexus_peer_critiques", {
          p_project_id: critiqueMatch[1],
          p_task_id: taskId
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { critiques: result.data ?? [] });
      }

      const synthesisMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/collaboration\/syntheses$/i);
      if (synthesisMatch && uuid(synthesisMatch[1]) && method === "POST") {
        const synthesis = validateCollaborationSynthesis(body.synthesis);
        if (!synthesis || !uuid(body.coordinatorParticipantId) ||
            (body.taskId !== undefined && !uuid(body.taskId)) ||
            body.round !== synthesis.round ||
            !["draft", "pending_approval"].includes(String(body.status))) {
          return invalid(res, "A synthesis requires a coordinator participant, a valid round (1-3) matching the synthesis payload, a bounded findings/open-questions payload, and draft or pending_approval status.");
        }
        const result = await supabase.rpc("save_core_nexus_collaboration_synthesis", {
          p_project_id: synthesisMatch[1],
          p_task_id: uuid(body.taskId) ? body.taskId : null,
          p_round: synthesis.round,
          p_coordinator_participant_id: body.coordinatorParticipantId,
          p_synthesis: synthesis,
          p_status: String(body.status)
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "SYNTHESIS_NOT_SAVED" });
        return reply(res, 201, { synthesisId: result.data, status: String(body.status) });
      }
      if (synthesisMatch && uuid(synthesisMatch[1]) && method === "GET") {
        const taskId = new URL(req.url ?? "/", "http://localhost").searchParams.get("taskId");
        if (taskId !== null && !uuid(taskId)) return invalid(res, "taskId must be a valid UUID when supplied.");
        const result = await supabase.rpc("list_core_nexus_collaboration_syntheses", {
          p_project_id: synthesisMatch[1],
          p_task_id: taskId
        });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { syntheses: result.data ?? [] });
      }

      const synthesisReviewMatch = pathname.match(/^\/collaboration\/syntheses\/([0-9a-f-]+)\/(approve|return)$/i);
      if (synthesisReviewMatch && uuid(synthesisReviewMatch[1]) && method === "POST") {
        if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 2000)) {
          return invalid(res, "A review note is limited to 2,000 characters.");
        }
        const approve = synthesisReviewMatch[2].toLowerCase() === "approve";
        const result = await supabase.rpc("review_core_nexus_collaboration_synthesis", {
          p_synthesis_id: synthesisReviewMatch[1],
          p_approve: approve,
          p_note: typeof body.note === "string" ? body.note : null
        });
        if (result.error) return databaseFailure(res, result.error);
        if (!uuid(result.data)) return databaseFailure(res, { code: "SYNTHESIS_NOT_REVIEWED" });
        return reply(res, 200, {
          synthesisId: synthesisReviewMatch[1],
          status: approve ? "approved" : "returned_for_revision"
        });
      }

      const voiceProjectMatch = pathname.match(/^\/projects\/([0-9a-f-]+)\/voice-sessions$/i);
      if (voiceProjectMatch && uuid(voiceProjectMatch[1]) && method === "GET") {
        const result = await supabase.from("voice_sessions")
          .select("id,project_id,created_at,ended_at")
          .eq("project_id", voiceProjectMatch[1])
          .is("ended_at", null)
          .order("created_at", { ascending: false });
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { sessions: result.data ?? [] });
      }

      if (pathname === "/voice/sessions" && method === "POST") {
        if (!uuid(body.projectId)) return invalid(res, "A valid projectId is required.");
        const result = await supabase.from("voice_sessions")
          .insert({ project_id: body.projectId, created_by: ownerId })
          .select("id,project_id,created_by,created_at")
          .single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 201, { session: result.data });
      }

      const voiceConsentMeMatch = pathname.match(/^\/voice\/sessions\/([0-9a-f-]+)\/consents\/me$/i);
      if (voiceConsentMeMatch && uuid(voiceConsentMeMatch[1]) && method === "GET") {
        const participant = await supabase.rpc("ensure_core_nexus_participant");
        if (participant.error) return databaseFailure(res, participant.error);
        if (!uuid(participant.data)) return databaseFailure(res, { code: "PARTICIPANT_NOT_READY" });
        const result = await supabase.from("voice_consents")
          .select("session_id,participant_id,transcription,translation,synthesis,voice_preserving_dubbing,updated_at")
          .eq("session_id", voiceConsentMeMatch[1])
          .eq("participant_id", participant.data)
          .maybeSingle();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, {
          consent: result.data ?? {
            session_id: voiceConsentMeMatch[1],
            participant_id: participant.data,
            transcription: false,
            translation: false,
            synthesis: false,
            voice_preserving_dubbing: false,
            updated_at: null
          }
        });
      }

      match = pathname.match(/^\/voice\/sessions\/([0-9a-f-]+)\/consents$/i);
      if (match && uuid(match[1]) && method === "PUT") {
        if (!uuid(body.participantId)) return invalid(res, "A valid participantId is required.");
        const consent = validateVoiceConsent(body);
        if (!consent) return invalid(res, "Consent flags must be booleans; voice-preserving dubbing also requires synthesis consent.");
        const result = await supabase.from("voice_consents").upsert({
          session_id: match[1], participant_id: body.participantId, ...consent,
          updated_at: new Date().toISOString()
        }, { onConflict: "session_id,participant_id" })
          .select("session_id,participant_id,transcription,translation,synthesis,voice_preserving_dubbing,updated_at")
          .single();
        if (result.error) return databaseFailure(res, result.error);
        return reply(res, 200, { consent: result.data });
      }

      if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "DELETE") {
        res.setHeader("Allow", "GET, POST, PUT, DELETE, OPTIONS");
        return reply(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "This HTTP method is not supported." } });
      }
      return reply(res, 404, { error: { code: "NOT_FOUND", message: "The requested API resource does not exist." } });
    } catch (error: any) {
      console.error("Core Nexus API request failed", { name: error?.name ?? "Error" });
      return reply(res, 500, { error: { code: "INTERNAL_ERROR", message: "The request could not be completed." } });
    }
  };
}

export default createApiHandler();
