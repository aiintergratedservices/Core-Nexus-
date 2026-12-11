package com.corenexus.mobile.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class RoomMessage(val sender: String, val content: String)

/**
 * Device-local room history. Not encrypted, not synchronized. Never store keys or secrets here.
 * Supports attributed entries (v2) and migrates alpha-1 string lists on read.
 */
class LocalRoomStore(context: Context) {
    private val prefs = context.getSharedPreferences("core_nexus_local_room", Context.MODE_PRIVATE)

    fun messages(): List<RoomMessage> {
        prefs.getString(KEY_MESSAGES_V2, null)?.let { raw ->
            return runCatching { parse(raw) }.getOrDefault(emptyList())
        }
        val legacy = prefs.getString(KEY_MESSAGES_V1, null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(legacy)
            List(arr.length()) { i -> RoomMessage(LOCAL_SENDER, arr.optString(i)) }
                .filter { it.content.isNotBlank() }
                .takeLast(MAX_MESSAGES)
        }.getOrDefault(emptyList())
    }

    /** Compatibility for screens that still expect a flat string list. */
    fun loadMessages(): List<String> = messages().map { msg ->
        if (msg.sender == LOCAL_SENDER) msg.content else "${msg.sender}: ${msg.content}"
    }

    fun appendMessage(sender: String, content: String): List<RoomMessage> {
        val body = content.trim().take(MAX_CONTENT_CHARS)
        if (body.isEmpty()) return messages()
        val label = sender.trim().take(MAX_SENDER_CHARS).ifEmpty { "Unknown" }
        val updated = (messages() + RoomMessage(label, body)).takeLast(MAX_MESSAGES)
        persist(updated)
        return updated
    }

    /** Compatibility for flat string appends used by the local panel runtime. */
    fun appendMessage(message: String): List<String> {
        appendMessage(LOCAL_SENDER, message)
        return loadMessages()
    }

    fun clear() {
        prefs.edit().remove(KEY_MESSAGES_V2).remove(KEY_MESSAGES_V1).apply()
    }

    private fun persist(updated: List<RoomMessage>) {
        val arr = JSONArray()
        updated.forEach { arr.put(JSONObject().put("sender", it.sender).put("content", it.content)) }
        prefs.edit().putString(KEY_MESSAGES_V2, arr.toString()).apply()
    }

    private fun parse(raw: String): List<RoomMessage> {
        val arr = JSONArray(raw)
        return List(arr.length()) { i ->
            val obj = arr.getJSONObject(i)
            RoomMessage(obj.optString("sender", "Unknown"), obj.optString("content", ""))
        }.filter { it.content.isNotBlank() }.takeLast(MAX_MESSAGES)
    }

    private companion object {
        const val KEY_MESSAGES_V1 = "messages_v1"
        const val KEY_MESSAGES_V2 = "messages_v2"
        const val LOCAL_SENDER = "You"
        const val MAX_MESSAGES = 200
        const val MAX_CONTENT_CHARS = 16_000
        const val MAX_SENDER_CHARS = 80
    }
}
