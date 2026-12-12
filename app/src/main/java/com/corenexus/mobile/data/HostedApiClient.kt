package com.corenexus.mobile.data

import com.corenexus.mobile.BuildConfig
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.auth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.Base64
import java.net.URL

data class HostedProject(
    val id: String,
    val name: String,
    val description: String,
    val createdAt: String
)

data class HostedInvitation(
    val id: String,
    val projectId: String,
    val role: String,
    val expiresAt: String
)

data class HostedRoomInvitation(
    val id: String,
    val projectId: String,
    val role: String,
    val expiresAt: String,
    val code: String
)

data class HostedRoomJoinRequest(
    val id: String,
    val invitationId: String,
    val requesterOwnerId: String,
    val subjectType: String,
    val externalSubject: String,
    val displayName: String,
    val role: String,
    val status: String,
    val createdAt: String
)

data class HostedParticipant(
    val id: String,
    val displayName: String,
    val subjectType: String
)

data class HostedMessage(
    val id: String,
    val participantId: String,
    val kind: String,
    val content: String,
    val createdAt: String
)

data class HostedMember(
    val participantId: String,
    val displayName: String,
    val subjectType: String,
    val role: String,
    val externalSubject: String = ""
)

data class HostedDelegation(
    val id: String,
    val participantId: String,
    val purpose: String,
    val allowedActions: List<String>,
    val expiresAt: String,
    val revokedAt: String?
)

data class HostedVoiceSession(
    val id: String,
    val projectId: String,
    val createdAt: String,
    val endedAt: String? = null
)

data class HostedAgentTask(
    val id: String,
    val projectId: String,
    val requesterParticipantId: String,
    val targetParticipantId: String,
    val purpose: String,
    val input: String,
    val status: String,
    val failureCode: String?,
    val resultMessageId: String?,
    val expiresAt: String,
    val createdAt: String,
    val claimedAt: String?,
    val completedAt: String?
)

data class HostedAgentTaskCheckpoint(
    val taskId: String,
    val participantId: String,
    val displayName: String,
    val checkpoint: JSONObject,
    val updatedAt: String
)

data class HostedVoiceConsent(
    val transcription: Boolean,
    val translation: Boolean,
    val synthesis: Boolean,
    val voicePreservingDubbing: Boolean
)

class HostedApiException(val statusCode: Int, message: String) : Exception(message)

class HostedApiClient(
    private val supabase: SupabaseClient,
    private val baseUrl: String = BuildConfig.NEXUS_API_BASE_URL
) {
    companion object {
        private const val MAX_RESPONSE_BYTES = 1_000_000

        fun isConfigured(): Boolean = isSecureBaseUrl(BuildConfig.NEXUS_API_BASE_URL)

        internal fun isSecureBaseUrl(value: String): Boolean = try {
            val uri = URI(value.trim())
            uri.scheme.equals("https", ignoreCase = true) &&
                !uri.host.isNullOrBlank() && uri.userInfo == null && uri.query == null &&
                uri.fragment == null && (uri.path.isEmpty() || uri.path == "/")
        } catch (_: Exception) {
            false
        }
    }

    suspend fun registerGatewayParticipant(projectId: String, gatewayId: String, displayName: String): String {
        requireUuid(projectId)
        require(gatewayId.isNotBlank() && gatewayId.length <= 256)
        require(displayName.isNotBlank() && displayName.length <= 120)
        val response = request(
            "POST", "/projects/$projectId/gateway-participants",
            JSONObject().put("gatewayId", gatewayId).put("displayName", displayName)
        )
        return response.getString("participantId")
    }

    suspend fun currentParticipant(): HostedParticipant {
        val item = request("GET", "/me").getJSONObject("participant")
        return HostedParticipant(
            id = item.getString("id"),
            displayName = item.optString("display_name"),
            subjectType = item.optString("subject_type")
        )
    }

    suspend fun listMembers(projectId: String): List<HostedMember> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/members")
        val array = response.optJSONArray("members") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val participant = item.optJSONObject("participants") ?: JSONObject()
            HostedMember(
                participantId = participant.optString("id"),
                displayName = participant.optString("display_name", "Participant"),
                subjectType = participant.optString("subject_type", "human"),
                role = item.optString("role", "contributor"),
                externalSubject = participant.optString("external_subject")
            )
        }
    }

    suspend fun listMessages(projectId: String): List<HostedMessage> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/messages")
        val array = response.optJSONArray("messages") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedMessage(
                id = item.optString("id"),
                participantId = item.optString("participant_id"),
                kind = item.optString("kind"),
                content = item.optString("content"),
                createdAt = item.optString("created_at")
            )
        }
    }

    suspend fun postMessage(projectId: String, participantId: String, content: String): HostedMessage =
        postAttributedMessage(projectId, participantId, content, "human", JSONObject().put("source", "android"))

    suspend fun postAgentMessage(
        projectId: String,
        participantId: String,
        content: String,
        gatewayId: String,
        purpose: String
    ): HostedMessage = postAttributedMessage(
        projectId,
        participantId,
        content,
        "agent",
        JSONObject()
            .put("source", "personal-agent-gateway")
            .put("gatewayId", gatewayId)
            .put("purpose", purpose)
    )

    private suspend fun postAttributedMessage(
        projectId: String,
        participantId: String,
        content: String,
        kind: String,
        provenance: JSONObject
    ): HostedMessage {
        requireUuid(projectId)
        requireUuid(participantId)
        require(kind == "human" || kind == "agent")
        require(content.isNotBlank() && content.length <= 100_000) { "Message must be 1–100,000 characters." }
        val response = request(
            "POST", "/projects/$projectId/messages",
            JSONObject()
                .put("participantId", participantId)
                .put("kind", kind)
                .put("content", content)
                .put("provenance", provenance)
        )
        val item = response.getJSONObject("message")
        return HostedMessage(
            id = item.getString("id"),
            participantId = item.getString("participant_id"),
            kind = item.getString("kind"),
            content = item.getString("content"),
            createdAt = item.getString("created_at")
        )
    }

    suspend fun listDelegations(projectId: String): List<HostedDelegation> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/delegations")
        val array = response.optJSONArray("delegations") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val actions = item.optJSONArray("allowed_actions") ?: JSONArray()
            HostedDelegation(
                id = item.optString("id"),
                participantId = item.optString("subject_participant_id"),
                purpose = item.optString("purpose"),
                allowedActions = (0 until actions.length()).map { actions.optString(it) },
                expiresAt = item.optString("expires_at"),
                revokedAt = item.optString("revoked_at").takeIf { it.isNotBlank() && it != "null" }
            )
        }
    }

    suspend fun createDelegation(
        projectId: String,
        participantId: String,
        purpose: String,
        allowedActions: List<String>,
        dataReferences: List<String>,
        expiresAt: String
    ): HostedDelegation {
        requireUuid(projectId)
        requireUuid(participantId)
        require(purpose.isNotBlank() && purpose.length <= 500)
        val supported = setOf("read_selected_context", "contribute", "critique", "invoke_provider")
        require(allowedActions.isNotEmpty() && allowedActions.size <= 4 && allowedActions.all { it in supported })
        require(dataReferences.size <= 50)
        val response = request(
            "POST", "/projects/$projectId/delegations",
            JSONObject()
                .put("subjectParticipantId", participantId)
                .put("purpose", purpose.trim())
                .put("allowedActions", JSONArray(allowedActions))
                .put("dataReferences", JSONArray(dataReferences))
                .put("providerAllowlist", JSONArray())
                .put("expiresAt", expiresAt)
                .put("consentReceipt", JSONObject().put("approvedInApp", true).put("approvedAt", java.time.Instant.now().toString()))
        )
        val item = response.getJSONObject("delegation")
        return HostedDelegation(
            id = item.getString("id"),
            participantId = item.getString("subject_participant_id"),
            purpose = item.getString("purpose"),
            allowedActions = allowedActions,
            expiresAt = item.getString("expires_at"),
            revokedAt = null
        )
    }

    suspend fun listProjectAgentGrants(projectId: String): List<HostedDelegation> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/agent-grants")
        val array = response.optJSONArray("grants") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val actions = item.optJSONArray("allowed_actions") ?: JSONArray()
            HostedDelegation(
                id = item.optString("delegation_id"),
                participantId = item.optString("subject_participant_id"),
                purpose = item.optString("purpose"),
                allowedActions = (0 until actions.length()).mapNotNull { actions.optString(it).takeIf(String::isNotBlank) },
                expiresAt = item.optString("expires_at"),
                revokedAt = item.optString("revoked_at").takeIf { it.isNotBlank() && it != "null" }
            )
        }
    }

    suspend fun listAgentTasks(projectId: String): List<HostedAgentTask> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/agent-tasks")
        val array = response.optJSONArray("tasks") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedAgentTask(
                id = item.optString("id"),
                projectId = item.optString("project_id"),
                requesterParticipantId = item.optString("requester_participant_id"),
                targetParticipantId = item.optString("target_participant_id"),
                purpose = item.optString("purpose"),
                input = item.optString("input"),
                status = item.optString("status"),
                failureCode = item.optString("failure_code").takeIf { it.isNotBlank() && it != "null" },
                resultMessageId = item.optString("result_message_id").takeIf { it.isNotBlank() && it != "null" },
                expiresAt = item.optString("expires_at"),
                createdAt = item.optString("created_at"),
                claimedAt = item.optString("claimed_at").takeIf { it.isNotBlank() && it != "null" },
                completedAt = item.optString("completed_at").takeIf { it.isNotBlank() && it != "null" }
            )
        }
    }

    suspend fun queueAgentTask(
        projectId: String,
        requesterParticipantId: String,
        targetParticipantId: String,
        purpose: String,
        input: String
    ): String {
        requireUuid(projectId)
        requireUuid(requesterParticipantId)
        requireUuid(targetParticipantId)
        require(purpose.isNotBlank() && purpose.length <= 500)
        require(input.isNotBlank() && input.length <= 4_000)
        val response = request(
            "POST", "/projects/$projectId/agent-tasks",
            JSONObject()
                .put("requesterParticipantId", requesterParticipantId)
                .put("targetParticipantId", targetParticipantId)
                .put("purpose", purpose.trim())
                .put("input", input)
        )
        return response.getString("taskId")
    }

    suspend fun claimAgentTask(taskId: String) {
        requireUuid(taskId)
        request("POST", "/agent-tasks/$taskId/claim")
    }

    suspend fun completeAgentTask(taskId: String, output: String) {
        requireUuid(taskId)
        require(output.isNotBlank() && output.length <= 100_000)
        request("POST", "/agent-tasks/$taskId/complete", JSONObject().put("output", output))
    }

    suspend fun failAgentTask(taskId: String, failureCode: String) {
        requireUuid(taskId)
        require(Regex("^[A-Za-z0-9_]{1,64}$").matches(failureCode))
        request("POST", "/agent-tasks/$taskId/fail", JSONObject().put("failureCode", failureCode))
    }

    suspend fun cancelAgentTask(taskId: String) {
        requireUuid(taskId)
        request("POST", "/agent-tasks/$taskId/cancel")
    }

    suspend fun saveAgentTaskCheckpoint(taskId: String, checkpoint: JSONObject): String {
        requireUuid(taskId)
        val response = request(
            "POST", "/agent-tasks/$taskId/checkpoint",
            JSONObject().put("checkpoint", checkpoint)
        )
        return response.getString("checkpointId")
    }

    suspend fun getAgentTaskCheckpoint(taskId: String): JSONObject? {
        requireUuid(taskId)
        return request("GET", "/agent-tasks/$taskId/checkpoint").optJSONObject("checkpoint")
    }

    suspend fun listProjectAgentTaskCheckpoints(projectId: String): List<HostedAgentTaskCheckpoint> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/agent-checkpoints")
        val array = response.optJSONArray("checkpoints") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            val checkpoint = item.optJSONObject("checkpoint") ?: return@mapNotNull null
            HostedAgentTaskCheckpoint(
                taskId = item.optString("task_id"),
                participantId = item.optString("participant_id"),
                displayName = item.optString("display_name"),
                checkpoint = checkpoint,
                updatedAt = item.optString("updated_at")
            )
        }
    }

    suspend fun listVoiceSessions(projectId: String): List<HostedVoiceSession> {
        requireUuid(projectId)
        val response = request("GET", "/projects/$projectId/voice-sessions")
        val array = response.optJSONArray("sessions") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedVoiceSession(
                id = item.optString("id"),
                projectId = item.optString("project_id"),
                createdAt = item.optString("created_at"),
                endedAt = item.optString("ended_at").takeIf { it.isNotBlank() && it != "null" }
            )
        }
    }

    suspend fun createVoiceSession(projectId: String): HostedVoiceSession {
        requireUuid(projectId)
        val item = request("POST", "/voice/sessions", JSONObject().put("projectId", projectId))
            .getJSONObject("session")
        return HostedVoiceSession(
            id = item.getString("id"),
            projectId = item.getString("project_id"),
            createdAt = item.optString("created_at"),
            endedAt = item.optString("ended_at").takeIf { it.isNotBlank() && it != "null" }
        )
    }

    suspend fun getVoiceConsent(sessionId: String): HostedVoiceConsent {
        requireUuid(sessionId)
        val item = request("GET", "/voice/sessions/$sessionId/consents/me").getJSONObject("consent")
        return HostedVoiceConsent(
            transcription = item.optBoolean("transcription", false),
            translation = item.optBoolean("translation", false),
            synthesis = item.optBoolean("synthesis", false),
            voicePreservingDubbing = item.optBoolean("voice_preserving_dubbing", false)
        )
    }


    suspend fun updateVoiceConsent(
        sessionId: String,
        participantId: String,
        transcription: Boolean,
        translation: Boolean,
        synthesis: Boolean,
        voicePreservingDubbing: Boolean
    ): JSONObject {
        requireUuid(sessionId)
        requireUuid(participantId)
        require(!voicePreservingDubbing || synthesis) {
            "Voice-preserving dubbing requires separate synthesis consent."
        }
        return request(
            "PUT", "/voice/sessions/$sessionId/consents",
            JSONObject()
                .put("participantId", participantId)
                .put("transcription", transcription)
                .put("translation", translation)
                .put("synthesis", synthesis)
                .put("voicePreservingDubbing", voicePreservingDubbing)
        ).getJSONObject("consent")
    }

    suspend fun revokeDelegation(delegationId: String) {
        requireUuid(delegationId)
        request("POST", "/delegations/$delegationId/revoke")
    }

    private fun requireUuid(value: String) {
        require(runCatching { java.util.UUID.fromString(value).toString() == value.lowercase() }.getOrDefault(false)) {
            "A valid resource ID is required."
        }
    }

    suspend fun listProjects(): List<HostedProject> {
        val response = request("GET", "/projects")
        val array = response.optJSONArray("projects") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedProject(
                id = item.optString("id"),
                name = item.optString("name"),
                description = item.optString("description"),
                createdAt = item.optString("created_at")
            )
        }
    }

    suspend fun listPendingInvitations(): List<HostedInvitation> {
        val response = request("GET", "/invitations")
        val array = response.optJSONArray("invitations") ?: JSONArray()
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedInvitation(
                id = item.optString("id"),
                projectId = item.optString("project_id"),
                role = item.optString("role"),
                expiresAt = item.optString("expires_at")
            )
        }
    }

    suspend fun createProject(name: String, description: String = ""): HostedProject {
        require(name.isNotBlank() && name.length <= 120)
        val response = request(
            "POST", "/projects",
            JSONObject().put("name", name.trim()).put("description", description.take(4000))
        )
        val item = response.getJSONObject("project")
        return HostedProject(
            item.getString("id"), item.getString("name"),
            item.optString("description"), item.optString("created_at")
        )
    }

    suspend fun createInvitation(projectId: String, inviteeAuthSubject: String, role: String = "contributor"): HostedInvitation {
        require(role in setOf("contributor", "observer"))
        val response = request(
            "POST", "/projects/$projectId/invitations",
            JSONObject().put("inviteeAuthSubject", inviteeAuthSubject).put("role", role)
        )
        val item = response.getJSONObject("invitation")
        return HostedInvitation(
            item.getString("id"), item.getString("project_id"),
            item.getString("role"), item.getString("expires_at")
        )
    }

    suspend fun createRoomInvitation(projectId: String, role: String = "contributor"): HostedRoomInvitation {
        requireUuid(projectId)
        require(role in setOf("contributor", "observer"))
        val code = newUrlSecret()
        val expiresAt = Instant.now().plus(6, ChronoUnit.DAYS).plus(23, ChronoUnit.HOURS).toString()
        val raw = supabaseRpc(
            "create_core_nexus_room_invitation",
            JSONObject()
                .put("p_project_id", projectId)
                .put("p_code_hash", sha256Hex(code))
                .put("p_role", role)
                .put("p_expires_at", expiresAt)
        )
        val invitationId = org.json.JSONTokener(raw).nextValue() as? String
            ?: throw HostedApiException(502, "Supabase returned an invalid invitation ID.")
        return HostedRoomInvitation(invitationId, projectId, role, expiresAt, code)
    }

    suspend fun redeemRoomInvitation(
        code: String,
        displayName: String,
        subjectType: String,
        externalSubject: String
    ): String {
        require(code.matches(Regex("^[A-Za-z0-9_-]{43}$")))
        require(displayName.isNotBlank() && displayName.length <= 120)
        require(subjectType in setOf("agent", "gateway"))
        require(externalSubject.isNotBlank() && externalSubject.length <= 256)
        val response = request(
            "POST", "/room-invitations/redeem",
            JSONObject()
                .put("code", code)
                .put("displayName", displayName.trim())
                .put("subjectType", subjectType)
                .put("externalSubject", externalSubject.trim())
        )
        return response.getString("requestId")
    }

    suspend fun listRoomJoinRequests(projectId: String): List<HostedRoomJoinRequest> {
        requireUuid(projectId)
        val raw = supabaseRpc(
            "list_core_nexus_room_join_requests",
            JSONObject().put("p_project_id", projectId)
        )
        val array = JSONArray(raw)
        return (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            HostedRoomJoinRequest(
                id = item.optString("request_id"),
                invitationId = item.optString("invitation_id"),
                requesterOwnerId = item.optString("requester_owner_id"),
                subjectType = item.optString("subject_type"),
                externalSubject = item.optString("external_subject"),
                displayName = item.optString("display_name"),
                role = item.optString("role"),
                status = item.optString("status"),
                createdAt = item.optString("created_at")
            )
        }
    }

    suspend fun reviewRoomJoinRequest(projectId: String, requestId: String, approve: Boolean): String? {
        requireUuid(projectId)
        requireUuid(requestId)
        supabaseRpc(
            "review_core_nexus_room_join_request",
            JSONObject()
                .put("p_project_id", projectId)
                .put("p_request_id", requestId)
                .put("p_approve", approve)
        )
        if (!approve) return null

        val credential = "cnx_agent_" + newUrlSecret()
        val expiresAt = Instant.now().plus(29, ChronoUnit.DAYS).plus(23, ChronoUnit.HOURS).toString()
        val raw = supabaseRpc(
            "issue_core_nexus_agent_credential",
            JSONObject()
                .put("p_project_id", projectId)
                .put("p_request_id", requestId)
                .put("p_token_hash", sha256Hex(credential))
                .put("p_expires_at", expiresAt)
        )
        org.json.JSONTokener(raw).nextValue() as? String
            ?: throw HostedApiException(502, "Supabase did not confirm the agent credential.")
        return credential
    }

    suspend fun revokeRoomInvitation(projectId: String, invitationId: String) {
        requireUuid(projectId)
        requireUuid(invitationId)
        supabaseRpc(
            "revoke_core_nexus_room_invitation",
            JSONObject().put("p_project_id", projectId).put("p_invitation_id", invitationId)
        )
    }

    private fun newUrlSecret(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    private fun sha256Hex(value: String): String =
        MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }

    private suspend fun supabaseRpc(function: String, body: JSONObject): String =
        withContext(Dispatchers.IO) {
            val projectUrl = BuildConfig.SUPABASE_URL.trimEnd('/')
            val publishableKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY
            require(projectUrl.startsWith("https://") && publishableKey.isNotBlank()) {
                "Set the Core Nexus Supabase URL and publishable key in this build."
            }
            val accessToken = supabase.auth.currentAccessTokenOrNull()
                ?: throw HostedApiException(401, "Sign in before managing the project room.")
            val connection = URL("$projectUrl/rest/v1/rpc/$function").openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "POST"
                connection.connectTimeout = 10_000
                connection.readTimeout = 20_000
                connection.doOutput = true
                connection.setRequestProperty("apikey", publishableKey)
                connection.setRequestProperty("Authorization", "Bearer $accessToken")
                connection.setRequestProperty("Accept", "application/json")
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val output = ByteArrayOutputStream()
                stream?.use { input ->
                    val buffer = ByteArray(4096)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                        if (output.size() > 256_000) {
                            throw HostedApiException(502, "Supabase RPC response exceeded the size limit.")
                        }
                    }
                }
                val text = String(output.toByteArray(), Charsets.UTF_8)
                if (status !in 200..299) {
                    val message = runCatching { JSONObject(text).optString("message") }
                        .getOrNull()?.takeIf { it.isNotBlank() }
                        ?: "Supabase room operation failed ($status)."
                    throw HostedApiException(status, message.take(240))
                }
                text
            } finally {
                connection.disconnect()
            }
        }

    suspend fun acceptInvitation(
        invitationId: String,
        displayName: String,
        subjectType: String = "human",
        externalSubject: String? = null
    ): String {
        val body = JSONObject()
            .put("displayName", displayName.trim())
            .put("subjectType", subjectType)
        externalSubject?.takeIf { it.isNotBlank() }?.let { body.put("externalSubject", it.trim()) }
        return request("POST", "/invitations/$invitationId/accept", body).getString("participantId")
    }

    private suspend fun request(method: String, path: String, body: JSONObject? = null): JSONObject =
        withContext(Dispatchers.IO) {
            require(isSecureBaseUrl(baseUrl)) { "Set NEXUS_API_BASE_URL to the deployed HTTPS API origin." }
            require(path.startsWith("/") && !path.contains("..")) { "Invalid API path." }
            val token = supabase.auth.currentAccessTokenOrNull()
                ?: throw HostedApiException(401, "Sign in before accessing hosted collaboration.")
            val connection = URL(baseUrl.trimEnd('/') + "/api/v1" + path).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = method
                connection.connectTimeout = 10_000
                connection.readTimeout = 20_000
                connection.instanceFollowRedirects = false
                connection.setRequestProperty("Accept", "application/json")
                connection.setRequestProperty("Authorization", "Bearer $token")
                if (body != null) {
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val output = ByteArrayOutputStream()
                stream?.use { input ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > MAX_RESPONSE_BYTES) {
                            throw HostedApiException(502, "The hosted API response exceeded the size limit.")
                        }
                        output.write(buffer, 0, count)
                    }
                }
                val text = String(output.toByteArray(), Charsets.UTF_8)
                val json = if (text.isBlank()) JSONObject() else runCatching { JSONObject(text) }
                    .getOrElse { throw HostedApiException(502, "The hosted API returned an invalid response.") }
                if (status !in 200..299) {
                    val message = json.optJSONObject("error")?.optString("message")
                        ?.takeIf { it.isNotBlank() } ?: "Hosted API request failed ($status)."
                    throw HostedApiException(status, message.take(240))
                }
                json
            } finally {
                connection.disconnect()
            }
        }

}
