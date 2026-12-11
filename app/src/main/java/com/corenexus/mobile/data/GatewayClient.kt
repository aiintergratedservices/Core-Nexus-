package com.corenexus.mobile.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.time.Instant
import java.util.UUID

data class GatewayDiscovery(
    val gatewayId: String,
    val displayName: String,
    val contractVersion: String,
    val capabilities: List<String>,
    val agentCapabilities: List<String>,
    val supportedProviders: List<String>,
    val supportedModels: List<String>
)

data class GatewayPairing(val accessToken: String, val connectionId: String, val expiresAt: String)
data class GatewayInvocationResult(val invocationId: String, val output: String, val provider: String, val model: String)
class GatewayException(message: String) : Exception(message)

/** Direct client for the open Personal Agent Gateway contract. */
object GatewayClient {
    private const val MAX_RESPONSE_BYTES = 262_144
    private const val MAX_GRANT_INPUT_CHARS = 4_000
    private const val CONNECT_TIMEOUT_MS = 8_000
    private const val READ_TIMEOUT_MS = 60_000

    fun normalizeOrigin(raw: String): String {
        val uri = runCatching { URI(raw.trim().trimEnd('/')) }
            .getOrElse { throw GatewayException("Enter a valid gateway URL.") }
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase()
        if (host.isNullOrBlank() || uri.userInfo != null || uri.query != null || uri.fragment != null ||
            (uri.path.isNotEmpty() && uri.path != "/")) {
            throw GatewayException("Use a gateway origin without credentials, query, or path.")
        }
        val loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
        if (scheme != "https" && !(scheme == "http" && loopback)) {
            throw GatewayException("Remote gateways must use HTTPS. HTTP is allowed only for localhost testing.")
        }
        return "$scheme://$host" + (if (uri.port >= 0) ":" + uri.port.toString() else "")
    }

    suspend fun discover(origin: String): GatewayDiscovery = withContext(Dispatchers.IO) {
        val root = request(normalizeOrigin(origin), "GET", "/.well-known/personal-agent-gateway")
        parseDiscoveryDocument(root)
    }

    internal fun parseDiscoveryDocument(root: JSONObject): GatewayDiscovery =
        buildDiscoveryDocument(
            version = root.optString("contractVersion", ""),
            gatewayId = root.optString("gatewayId", ""),
            displayName = root.optString("displayName", ""),
            capabilities = stringArray(root.optJSONArray("capabilities")),
            agentCapabilities = stringArray(root.optJSONArray("agentCapabilities")),
            supportedProviders = stringArray(root.optJSONArray("supportedProviders")),
            supportedModels = stringArray(root.optJSONArray("supportedModels"))
        )

    internal fun buildDiscoveryDocument(
        version: String,
        gatewayId: String,
        displayName: String,
        capabilities: List<String>,
        agentCapabilities: List<String>,
        supportedProviders: List<String>,
        supportedModels: List<String>
    ): GatewayDiscovery {
        if (version != "1.0") {
            throw GatewayException("Unsupported personal-agent gateway contract version: ${version.ifBlank { "missing" }}.")
        }
        if (gatewayId.isBlank() || displayName.isBlank()) {
            throw GatewayException("Gateway discovery is missing its stable ID or display name.")
        }
        return GatewayDiscovery(gatewayId, displayName, version, capabilities, agentCapabilities, supportedProviders, supportedModels)
    }

    suspend fun pair(origin: String, pairingCode: String): GatewayPairing = withContext(Dispatchers.IO) {
        require(pairingCode.isNotBlank()) { "Enter the owner-approved pairing code." }
        val body = JSONObject().put("pairingCode", pairingCode)
        val root = request(normalizeOrigin(origin), "POST", "/v1/pairing/exchange", body = body)
        val token = root.optString("accessToken")
        val connectionId = root.optString("connectionId")
        if (token.isBlank() || connectionId.isBlank()) throw GatewayException("Gateway returned an incomplete pairing response.")
        GatewayPairing(token, connectionId, root.optString("expiresAt"))
    }

    suspend fun createGrant(
        origin: String, ownerToken: String, connectionId: String, projectId: String,
        purpose: String, capability: String, provider: String, model: String
    ): String = withContext(Dispatchers.IO) {
        require(ownerToken.length >= 32) { "Owner token must be at least 32 characters." }
        require(projectId.isNotBlank() && purpose.isNotBlank() &&
            (capability.isNotBlank() || (provider.isNotBlank() && model.isNotBlank()))) {
            "Project, purpose, and either an agent capability or provider/model pair are required."
        }
        val body = JSONObject()
            .put("connectionId", connectionId)
            .put("projectId", projectId)
            .put("purpose", purpose)
        if (capability.isNotBlank()) body.put("allowedCapabilities", JSONArray().put(capability))
        if (provider.isNotBlank() && model.isNotBlank()) {
            body.put("allowedProviders", JSONArray().put(provider))
            body.put("allowedModels", JSONArray().put(model))
        }
        body
            .put("expiresAt", Instant.now().plusSeconds(86_400).toString())
            .put("maxInputChars", MAX_GRANT_INPUT_CHARS)
            .put("maxOutputChars", 12000)
            .put("maxInvocations", 30)
        val root = request(normalizeOrigin(origin), "POST", "/v1/grants", ownerToken, body)
        root.optString("grantId").takeIf { it.isNotBlank() }
            ?: throw GatewayException("Gateway did not return a grant identifier.")
    }

    suspend fun revokeConnection(origin: String, ownerToken: String, connectionId: String) = withContext(Dispatchers.IO) {
        request(normalizeOrigin(origin), "POST", "/v1/connections/$connectionId/revoke", ownerToken, JSONObject())
    }

    suspend fun revokeGrant(origin: String, ownerToken: String, grantId: String) = withContext(Dispatchers.IO) {
        require(ownerToken.length >= 32) { "Owner token must be at least 32 characters." }
        require(grantId.matches(Regex("^[0-9a-fA-F-]{36}$"))) { "Enter a valid grant ID." }
        request(normalizeOrigin(origin), "POST", "/v1/grants/$grantId/revoke", ownerToken, JSONObject())
    }

    suspend fun ownerOverview(origin: String, ownerToken: String): JSONObject = withContext(Dispatchers.IO) {
        require(ownerToken.length >= 32) { "Owner token must be at least 32 characters." }
        request(normalizeOrigin(origin), "GET", "/v1/owner/overview", ownerToken)
    }

    suspend fun invoke(
        origin: String, accessToken: String, grantId: String, projectId: String,
        purpose: String, capability: String, provider: String, model: String, input: String
    ): GatewayInvocationResult = withContext(Dispatchers.IO) {
        require(accessToken.isNotBlank() && grantId.isNotBlank()) { "Pair an agent and enter an active task grant." }
        require(input.isNotBlank() && input.length <= MAX_GRANT_INPUT_CHARS) { "Task input must be between 1 and 4,000 characters." }
        require(capability.isNotBlank() || (provider.isNotBlank() && model.isNotBlank())) { "Choose an agent capability or provider/model route." }
        val body = JSONObject()
            .put("requestId", UUID.randomUUID().toString())
            .put("sentAt", Instant.now().toString())
            .put("grantId", grantId)
            .put("projectId", projectId)
            .put("purpose", purpose)
            .put("input", input)
        if (capability.isNotBlank()) body.put("capability", capability)
        if (provider.isNotBlank() && model.isNotBlank()) {
            body.put("provider", provider)
            body.put("model", model)
        }
        val root = request(normalizeOrigin(origin), "POST", "/v1/invocations", accessToken, body)
        val output = root.optString("output")
        if (output.isBlank()) throw GatewayException("Agent returned an empty response.")
        GatewayInvocationResult(root.optString("invocationId"), output, root.optString("provider", provider), root.optString("model", model))
    }

    private fun stringArray(array: JSONArray?): List<String> =
        if (array == null) emptyList() else List(array.length()) { array.optString(it, "") }.filter { it.isNotBlank() }

    private fun request(origin: String, method: String, path: String, token: String? = null, body: JSONObject? = null): JSONObject {
        val connection = (URL(origin + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            instanceFollowRedirects = false
            setRequestProperty("Accept", "application/json")
            if (!token.isNullOrBlank()) setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > MAX_RESPONSE_BYTES) throw GatewayException("Gateway response exceeded the size limit.")
                    output.write(buffer, 0, count)
                }
                output.toString(Charsets.UTF_8.name())
            }.orEmpty()
            val parsed = runCatching { JSONObject(raw) }.getOrElse {
                throw GatewayException(if (status in 200..299) "Gateway returned invalid JSON." else "Gateway request failed (HTTP $status).")
            }
            if (status !in 200..299) {
                val error = parsed.optJSONObject("error")
                val code = error?.optString("code").orEmpty()
                val message = error?.optString("message").orEmpty()
                throw GatewayException(listOf(code, message).filter { it.isNotBlank() }.joinToString(": ").ifBlank { "Gateway request failed (HTTP $status)." })
            }
            return parsed
        } catch (e: GatewayException) {
            throw e
        } catch (_: Exception) {
            throw GatewayException("Could not reach the gateway. Check its address and network connection.")
        } finally {
            connection.disconnect()
        }
    }
}
