package com.corenexus.mobile.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class LegacyGatewayDiscovery(
    val gatewayId: String,
    val displayName: String,
    val contractVersion: String,
    val capabilities: List<String>,
    val supportedProviders: List<String>
)

data class LegacyGatewayPairing(val connectionId: String, val expiresAt: String)

/** Android client for discovery and owner-approved pairing. Remote gateways require HTTPS. */
class PersonalAgentGatewayClient(context: Context) {
    private val vault = SecretVault(context.applicationContext)
    private val prefs = context.applicationContext.getSharedPreferences("nexus_gateway_connection", Context.MODE_PRIVATE)

    fun discover(baseUrl: String): LegacyGatewayDiscovery {
        val root = normalizeAndValidate(baseUrl)
        val json = request("$root/.well-known/personal-agent-gateway", "GET", null)
        return LegacyGatewayDiscovery(
            json.getString("gatewayId"),
            json.getString("displayName"),
            json.getString("contractVersion"),
            json.optJSONArray("capabilities").toList(),
            json.optJSONArray("supportedProviders").toList()
        )
    }

    fun pair(baseUrl: String, pairingCode: String): LegacyGatewayPairing {
        require(pairingCode.isNotBlank()) { "Enter the owner-approved pairing code." }
        val root = normalizeAndValidate(baseUrl)
        val response = request(
            "$root/v1/pairing/exchange",
            "POST",
            JSONObject().put("pairingCode", pairingCode)
        )
        val token = response.getString("accessToken")
        val connectionId = response.getString("connectionId")
        require(token.length >= 32 && connectionId.isNotBlank()) { "Gateway returned an invalid pairing response." }
        vault.put(TOKEN_ID, token)
        prefs.edit().putString("base_url", root)
            .putString("connection_id", connectionId)
            .putString("expires_at", response.optString("expiresAt"))
            .apply()
        return LegacyGatewayPairing(connectionId, response.optString("expiresAt"))
    }

    fun connectionSummary(): String? {
        val id = prefs.getString("connection_id", null) ?: return null
        if (vault.get(TOKEN_ID).isNullOrBlank()) return null
        return "Paired · connection $id · expires " + prefs.getString("expires_at", "unknown")
    }

    /** Removes the local bearer token. The gateway owner must revoke the server connection separately. */
    fun disconnectLocally() {
        vault.remove(TOKEN_ID)
        prefs.edit().clear().apply()
    }

    private fun normalizeAndValidate(value: String): String {
        val parsed = URL(value.trim().trimEnd('/'))
        val loopback = parsed.host.equals("localhost", true) || parsed.host == "127.0.0.1" || parsed.host == "::1"
        require(parsed.protocol == "https" || (parsed.protocol == "http" && loopback)) {
            "Remote gateways must use HTTPS. HTTP is allowed only on this device for development."
        }
        require(parsed.userInfo == null && parsed.query == null && parsed.ref == null) {
            "Enter only the gateway origin, without credentials, query, or fragment."
        }
        require(parsed.path.isNullOrEmpty() || parsed.path == "/") {
            "Enter the gateway origin only, without an API path."
        }
        return parsed.protocol + "://" + parsed.authority
    }

    private fun request(endpoint: String, method: String, body: JSONObject?): JSONObject {
        val connection = URL(endpoint).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 8000
            connection.readTimeout = 12000
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Cache-Control", "no-store")
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val payload = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            val json = runCatching { JSONObject(payload) }.getOrElse { JSONObject() }
            if (status !in 200..299) {
                val message = json.optJSONObject("error")?.optString("message")
                    ?.takeIf { it.isNotBlank() } ?: "Gateway request failed (HTTP $status)."
                throw IllegalStateException(message)
            }
            return json
        } finally {
            connection.disconnect()
        }
    }

    private fun JSONArray?.toList(): List<String> {
        if (this == null) return emptyList()
        return (0 until length()).mapNotNull { optString(it).takeIf(String::isNotBlank) }
    }

    companion object {
        private const val TOKEN_ID = "personal_agent_gateway_access_token_v1"
    }
}
