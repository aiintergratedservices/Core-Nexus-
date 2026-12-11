package com.corenexus.mobile.data

import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Authenticated client for the hosted Collective API.
 *
 * The caller supplies a short-lived Supabase user access token. This class never
 * stores credentials, never accepts a service-role key, and never retries writes.
 * Until sign-in is configured, callers should keep using LocalRoomStore.
 */
class HostedCollectiveApi(
    baseUrl: String,
    private val accessToken: suspend () -> String?,
    private val connectionFactory: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
) {
    private val base = normalizeBaseUrl(baseUrl)

    suspend fun health(): JSONObject = request("GET", "/health", authenticated = false)

    suspend fun projects(): JSONArray = request("GET", "/projects")
        .optJSONArray("projects") ?: JSONArray()

    suspend fun createProject(name: String, description: String = ""): JSONObject {
        require(name.isNotBlank() && name.length <= 120) { "Project name must be 1–120 characters." }
        require(description.length <= 4_000) { "Project description is too long." }
        return request("POST", "/projects", JSONObject()
            .put("name", name.trim())
            .put("description", description))
            .getJSONObject("project")
    }

    suspend fun messages(projectId: String): JSONArray =
        request("GET", "/projects/${uuid(projectId)}/messages")
            .optJSONArray("messages") ?: JSONArray()

    suspend fun appendMessage(
        projectId: String,
        participantId: String,
        kind: String,
        content: String,
        provenance: JSONObject = JSONObject()
    ): JSONObject {
        require(kind == "human" || kind == "agent") { "Only human and delegated-agent messages may be submitted by clients." }
        require(content.isNotBlank() && content.length <= 100_000) { "Message content must be 1–100,000 characters." }
        return request("POST", "/projects/${uuid(projectId)}/messages", JSONObject()
            .put("participantId", uuid(participantId))
            .put("kind", kind)
            .put("content", content)
            .put("provenance", provenance))
            .getJSONObject("message")
    }

    suspend fun members(projectId: String): JSONArray =
        request("GET", "/projects/${uuid(projectId)}/members")
            .optJSONArray("members") ?: JSONArray()

    suspend fun invitations(): JSONArray =
        request("GET", "/invitations").optJSONArray("invitations") ?: JSONArray()

    suspend fun createInvitation(
        projectId: String,
        inviteeAuthSubject: String,
        role: String = "contributor"
    ): JSONObject {
        require(role == "contributor" || role == "observer") { "Invitation role is not supported." }
        return request("POST", "/projects/${uuid(projectId)}/invitations", JSONObject()
            .put("inviteeAuthSubject", uuid(inviteeAuthSubject))
            .put("role", role))
            .getJSONObject("invitation")
    }

    suspend fun acceptInvitation(
        invitationId: String,
        displayName: String,
        subjectType: String = "human",
        externalSubject: String? = null
    ): JSONObject {
        require(displayName.isNotBlank() && displayName.length <= 120) { "Display name must be 1–120 characters." }
        require(subjectType in setOf("human", "agent", "gateway")) { "Unsupported participant type." }
        require(subjectType == "human" || !externalSubject.isNullOrBlank()) {
            "Agent and gateway participants require an owner-selected external subject."
        }
        val body = JSONObject()
            .put("displayName", displayName.trim())
            .put("subjectType", subjectType)
        if (subjectType != "human") body.put("externalSubject", externalSubject!!.trim())
        return request("POST", "/invitations/${uuid(invitationId)}/accept", body)
    }

    suspend fun delegations(projectId: String): JSONArray =
        request("GET", "/projects/${uuid(projectId)}/delegations")
            .optJSONArray("delegations") ?: JSONArray()

    suspend fun createDelegation(
        projectId: String,
        subjectParticipantId: String,
        purpose: String,
        allowedActions: List<String>,
        dataReferences: List<String>,
        providerAllowlist: List<String>,
        expiresAt: String,
        consentReceipt: JSONObject
    ): JSONObject {
        require(purpose.isNotBlank() && purpose.length <= 500) { "Delegation purpose must be 1–500 characters." }
        require(allowedActions.isNotEmpty() && allowedActions.size <= 4) { "Choose at least one supported action." }
        require(allowedActions.all { it in setOf("read_selected_context", "contribute", "critique", "invoke_provider") }) {
            "Delegation contains an unsupported action."
        }
        require(dataReferences.size <= 50 && providerAllowlist.size <= 20) { "Delegation scope is too large." }
        val body = JSONObject()
            .put("subjectParticipantId", uuid(subjectParticipantId))
            .put("purpose", purpose.trim())
            .put("allowedActions", JSONArray(allowedActions))
            .put("dataReferences", JSONArray(dataReferences))
            .put("providerAllowlist", JSONArray(providerAllowlist))
            .put("expiresAt", expiresAt)
            .put("consentReceipt", consentReceipt)
        return request("POST", "/projects/${uuid(projectId)}/delegations", body)
            .getJSONObject("delegation")
    }

    suspend fun revokeDelegation(delegationId: String): JSONObject =
        request("POST", "/delegations/${uuid(delegationId)}/revoke")

    suspend fun createVoiceSession(projectId: String): JSONObject =
        request("POST", "/voice/sessions", JSONObject().put("projectId", uuid(projectId)))
            .getJSONObject("session")

    suspend fun updateVoiceConsent(
        sessionId: String,
        participantId: String,
        transcription: Boolean,
        translation: Boolean,
        synthesis: Boolean,
        voicePreservingDubbing: Boolean
    ): JSONObject {
        require(!voicePreservingDubbing || synthesis) {
            "Voice-preserving dubbing requires separate synthesis consent."
        }
        return request("PUT", "/voice/sessions/${uuid(sessionId)}/consents", JSONObject()
            .put("participantId", uuid(participantId))
            .put("transcription", transcription)
            .put("translation", translation)
            .put("synthesis", synthesis)
            .put("voicePreservingDubbing", voicePreservingDubbing))
            .getJSONObject("consent")
    }

    private suspend fun request(
        method: String,
        path: String,
        body: JSONObject? = null,
        authenticated: Boolean = true
    ): JSONObject {
        val token = if (authenticated) accessToken()?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw HostedApiException(401, "AUTH_REQUIRED", "Sign in to use hosted collaboration.") else null
        if (token != null) require(Regex("^[A-Za-z0-9._~+/_-]+=*$").matches(token)) {
            "The sign-in provider returned an invalid access token."
        }
        val url = URL(base + path)
        return withContext(Dispatchers.IO) {
            val connection = connectionFactory(url)
            try {
                connection.requestMethod = method
                connection.connectTimeout = CONNECT_TIMEOUT_MS
                connection.readTimeout = READ_TIMEOUT_MS
                connection.useCaches = false
                connection.setRequestProperty("Accept", "application/json")
                if (token != null) connection.setRequestProperty("Authorization", "Bearer $token")
                if (body != null) {
                    val bytes = body.toString().toByteArray(Charsets.UTF_8)
                    require(bytes.size <= MAX_REQUEST_BYTES) { "Request exceeds the 100 KB limit." }
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    connection.outputStream.use { it.write(bytes) }
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val payload = stream?.use { readBounded(it) }.orEmpty()
                val json = if (payload.isBlank()) JSONObject() else runCatching { JSONObject(payload) }
                    .getOrElse { throw HostedApiException(status, "INVALID_RESPONSE", "The collaboration service returned invalid data.") }
                if (status !in 200..299) {
                    val error = json.optJSONObject("error")
                    throw HostedApiException(
                        status,
                        error?.optString("code")?.takeIf { it.isNotBlank() } ?: "REQUEST_FAILED",
                        error?.optString("message")?.takeIf { it.isNotBlank() } ?: "The collaboration request failed."
                    )
                }
                json
            } finally {
                connection.disconnect()
            }
        }
    }

    private fun readBounded(input: java.io.InputStream): String {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8_192)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            if (output.size() + count > MAX_RESPONSE_BYTES) {
                throw HostedApiException(502, "RESPONSE_TOO_LARGE", "The collaboration service response was too large.")
            }
            output.write(buffer, 0, count)
        }
        return output.toString(Charsets.UTF_8.name())
    }

    private fun uuid(value: String): String {
        val parsed = runCatching { UUID.fromString(value) }.getOrElse {
            throw IllegalArgumentException("A valid resource ID is required.")
        }
        require(parsed.toString() == value.lowercase()) { "A valid resource ID is required." }
        return parsed.toString()
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 20_000
        private const val MAX_REQUEST_BYTES = 100_000
        private const val MAX_RESPONSE_BYTES = 1_000_000

        fun normalizeBaseUrl(value: String): String {
            val text = value.trim().trimEnd('/')
            val parsed = runCatching { URI(text) }.getOrElse {
                throw IllegalArgumentException("Enter a valid hosted API URL.")
            }
            val host = parsed.host?.lowercase().orEmpty()
            val loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
            require(parsed.scheme == "https" || (parsed.scheme == "http" && loopback)) {
                "Hosted collaboration requires HTTPS. HTTP is allowed only for localhost testing."
            }
            require(parsed.userInfo == null && parsed.query == null && parsed.fragment == null) {
                "The hosted API URL cannot contain credentials, query parameters, or fragments."
            }
            require(parsed.path.isEmpty() || parsed.path == "/" || parsed.path == "/api/v1") {
                "The hosted API URL must point to the API root, optionally ending in /api/v1."
            }
            require(host.isNotBlank()) { "A hosted API host is required." }
            val normalized = text.trimEnd('/')
            return if (parsed.path == "/api/v1") normalized else "$normalized/api/v1"
        }
    }
}

class HostedApiException(
    val status: Int,
    val code: String,
    message: String
) : Exception(message)
