package com.corenexus.mobile.data

import android.content.Context
import org.json.JSONArray

/**
 * Device-local room draft storage for the 6.0 alpha.
 * This is deliberately not presented as remote synchronization.
 * Do not store provider credentials, private agent memories, or consent records here.
 */
class LocalRoomStore(context: Context) {
    private val preferences = context.getSharedPreferences("core_nexus_local_room", Context.MODE_PRIVATE)

    fun loadMessages(): List<String> {
        val raw = preferences.getString(KEY_MESSAGES, null) ?: return emptyList()
        return runCatching {
            val json = JSONArray(raw)
            List(json.length()) { index -> json.getString(index) }
                .filter { it.isNotBlank() }
                .takeLast(MAX_MESSAGES)
        }.getOrDefault(emptyList())
    }

    fun appendMessage(message: String): List<String> {
        val normalized = message.trim().take(MAX_MESSAGE_LENGTH)
        if (normalized.isBlank()) return loadMessages()
        val updated = (loadMessages() + normalized).takeLast(MAX_MESSAGES)
        val json = JSONArray()
        updated.forEach(json::put)
        // apply() writes asynchronously without blocking the UI thread.
        preferences.edit().putString(KEY_MESSAGES, json.toString()).apply()
        return updated
    }

    fun clear() {
        preferences.edit().remove(KEY_MESSAGES).apply()
    }

    private companion object {
        const val KEY_MESSAGES = "messages_v1"
        const val MAX_MESSAGES = 200
        const val MAX_MESSAGE_LENGTH = 4000
    }
}
