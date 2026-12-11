package com.corenexus.mobile.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

data class SavedGatewayConnection(
    val gatewayId: String,
    val origin: String,
    val connectionId: String,
    val displayName: String,
    val grantId: String = "",
    val capability: String = "",
    val provider: String = "",
    val model: String = "",
    val projectId: String = "",
    val purpose: String = ""
)

class GatewayConnectionStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(): List<SavedGatewayConnection> {
        val raw = prefs.getString(KEY_CONNECTIONS, null)
        if (!raw.isNullOrBlank()) {
            return runCatching {
                val array = JSONArray(raw)
                List(array.length()) { index ->
                    val item = array.getJSONObject(index)
                    SavedGatewayConnection(
                        gatewayId = item.optString("gatewayId"),
                        origin = item.optString("origin"),
                        connectionId = item.optString("connectionId"),
                        displayName = item.optString("displayName"),
                        grantId = item.optString("grantId"),
                        capability = item.optString("capability"),
                        provider = item.optString("provider"),
                        model = item.optString("model"),
                        projectId = item.optString("projectId"),
                        purpose = item.optString("purpose")
                    )
                }.filter { it.gatewayId.isNotBlank() && it.origin.isNotBlank() && it.connectionId.isNotBlank() }
            }.getOrElse { emptyList() }
        }
        val origin = prefs.getString("origin", null).orEmpty()
        val connectionId = prefs.getString("connectionId", null).orEmpty()
        if (origin.isBlank() || connectionId.isBlank()) return emptyList()
        return listOf(
            SavedGatewayConnection(
                gatewayId = prefs.getString("gatewayId", origin).orEmpty(),
                origin = origin,
                connectionId = connectionId,
                displayName = prefs.getString("displayName", "Personal Agent").orEmpty()
            )
        )
    }

    fun save(connections: List<SavedGatewayConnection>) {
        val array = JSONArray()
        connections.takeLast(50).forEach { item ->
            array.put(
                JSONObject()
                    .put("gatewayId", item.gatewayId)
                    .put("origin", item.origin)
                    .put("connectionId", item.connectionId)
                    .put("displayName", item.displayName)
                    .put("grantId", item.grantId)
                    .put("capability", item.capability)
                    .put("provider", item.provider)
                    .put("model", item.model)
                    .put("projectId", item.projectId)
                    .put("purpose", item.purpose)
            )
        }
        prefs.edit().putString(KEY_CONNECTIONS, array.toString()).apply()
    }

    fun upsert(updated: SavedGatewayConnection): List<SavedGatewayConnection> {
        val current = load().filterNot { it.gatewayId == updated.gatewayId } + updated
        val bounded = current.takeLast(50)
        save(bounded)
        return bounded
    }

    fun remove(origin: String): List<SavedGatewayConnection> {
        val updated = load().filterNot { it.origin == origin }
        save(updated)
        return updated
    }

    private companion object {
        const val PREFS = "core_nexus_gateway"
        const val KEY_CONNECTIONS = "connections_v1"
    }
}

fun gatewayTokenKey(origin: String): String {
    val bytes = MessageDigest.getInstance("SHA-256").digest(origin.trim().trimEnd('/').toByteArray())
    val digest = bytes.joinToString("") { "%02x".format(it) }
    return "gateway_access_$digest"
}

data class GatewayContribution(
    val gatewayId: String,
    val displayName: String,
    val status: String,
    val output: String
)

/** Runs the saved, owner-authorized personal agents in parallel for one exact shared project/task scope. */
class GatewayRosterInvoker(context: Context) {
    private val store = GatewayConnectionStore(context)
    private val vault = SecretVault(context)

    suspend fun invokeOne(gatewayId: String, input: String, projectId: String, purpose: String): GatewayContribution {
        require(gatewayId.isNotBlank())
        require(input.isNotBlank() && input.length <= 4_000) { "Task input must be between 1 and 4,000 characters." }
        require(projectId.isNotBlank() && purpose.isNotBlank()) { "Project and approved task purpose are required." }
        val connection = store.load().firstOrNull {
            it.gatewayId == gatewayId && it.projectId == projectId && it.purpose == purpose && it.grantId.isNotBlank()
        } ?: return GatewayContribution(gatewayId, gatewayId, "skipped", "No local owner-approved connection matches this exact task scope.")
        val token = vault.get(gatewayTokenKey(connection.origin))
        if (token.isNullOrBlank()) {
            return GatewayContribution(connection.gatewayId, connection.displayName, "error", "No local encrypted connection token. Reconnect this agent.")
        }
        return try {
            val result = GatewayClient.invoke(
                connection.origin, token, connection.grantId,
                projectId, purpose, connection.capability, connection.provider,
                connection.model, input
            )
            GatewayContribution(connection.gatewayId, connection.displayName, "ok", result.output)
        } catch (error: Exception) {
            GatewayContribution(connection.gatewayId, connection.displayName, "error", error.message ?: "Agent invocation failed.")
        }
    }

    suspend fun invokeAll(input: String, projectId: String, purpose: String): List<GatewayContribution> {
        require(input.isNotBlank() && input.length <= 4_000) { "Task input must be between 1 and 4,000 characters." }
        require(projectId.isNotBlank() && purpose.isNotBlank()) { "Project and approved task purpose are required." }
        val authorized = store.load().filter { it.grantId.isNotBlank() }
        if (authorized.isEmpty()) return emptyList()

        val matching = authorized.filter { it.projectId == projectId && it.purpose == purpose }
        val mismatched = authorized.filterNot { it.projectId == projectId && it.purpose == purpose }
            .map { GatewayContribution(it.gatewayId, it.displayName, "skipped", "Not invoked: this agent's grant is for a different project or task purpose.") }

        val semaphore = Semaphore(5)
        val contributions = coroutineScope {
            matching.map { connection ->
                async {
                    semaphore.withPermit {
                        val token = vault.get(gatewayTokenKey(connection.origin))
                        if (token.isNullOrBlank()) {
                            GatewayContribution(connection.gatewayId, connection.displayName, "error", "No local encrypted connection token. Reconnect this agent.")
                        } else {
                            try {
                                val result = GatewayClient.invoke(
                                    connection.origin, token, connection.grantId,
                                    projectId, purpose, connection.capability, connection.provider,
                                    connection.model, input
                                )
                                GatewayContribution(connection.gatewayId, connection.displayName, "ok", result.output)
                            } catch (error: Exception) {
                                GatewayContribution(connection.gatewayId, connection.displayName, "error", error.message ?: "Agent invocation failed.")
                            }
                        }
                    }
                }
            }.awaitAll()
        }
        return contributions + mismatched
    }
}
