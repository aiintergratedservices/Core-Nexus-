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

class HostedApiException(val statusCode: Int, message: String) : Exception(message)

class HostedApiClient(
    private val supabase: SupabaseClient,
    private val baseUrl: String = BuildConfig.NEXUS_API_BASE_URL
) {
    companion object {
        fun isConfigured(): Boolean = isSecureBaseUrl(BuildConfig.NEXUS_API_BASE_URL)

        internal fun isSecureBaseUrl(value: String): Boolean = try {
            val uri = URI(value.trim())
            uri.scheme.equals("https", ignoreCase = true) &&
                !uri.host.isNullOrBlank() && uri.userInfo == null && uri.query == null && uri.fragment == null
        } catch (_: Exception) {
            false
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

    private companion object {
        const val MAX_RESPONSE_BYTES = 1_000_000
    }
}
