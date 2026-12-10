package com.corenexus.mobile.data

import android.content.Context
import com.corenexus.mobile.model.AgentConfig
import org.json.JSONArray
import org.json.JSONObject

/**
 * Device-local agent roster for the alpha.
 * Does not store provider secrets — those go in SecretVault by id when live keys are added.
 */
class AgentConfigStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(): List<AgentConfig> {
        val raw = prefs.getString(KEY, null) ?: return defaultAgents()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                AgentConfig(
                    id = o.getString("id"),
                    name = o.getString("name"),
                    kind = o.optString("kind", "fake"),
                    baseUrl = o.optString("baseUrl", ""),
                    model = o.optString("model", "fake-local"),
                    enabled = o.optBoolean("enabled", false)
                )
            }
        }.getOrElse { defaultAgents() }
    }

    fun save(agents: List<AgentConfig>) {
        val arr = JSONArray()
        agents.forEach { a ->
            arr.put(
                JSONObject()
                    .put("id", a.id)
                    .put("name", a.name)
                    .put("kind", a.kind)
                    .put("baseUrl", a.baseUrl)
                    .put("model", a.model)
                    .put("enabled", a.enabled)
            )
        }
        prefs.edit().putString(KEY, arr.toString()).apply()
    }

    fun upsert(agent: AgentConfig): List<AgentConfig> {
        val current = load().toMutableList()
        val idx = current.indexOfFirst { it.id == agent.id }
        if (idx >= 0) current[idx] = agent else current.add(agent)
        save(current)
        return current
    }

    fun setEnabled(id: String, enabled: Boolean): List<AgentConfig> {
        val updated = load().map { if (it.id == id) it.copy(enabled = enabled) else it }
        save(updated)
        return updated
    }

    companion object {
        private const val PREFS = "core_nexus_agents"
        private const val KEY = "agents_v1"

        fun defaultAgents(): List<AgentConfig> = listOf(
            AgentConfig(id = "fake-alpha", name = "Alpha (fake)", kind = "fake", model = "fake-alpha", enabled = true),
            AgentConfig(id = "fake-beta", name = "Beta (fake)", kind = "fake", model = "fake-beta", enabled = true),
            AgentConfig(id = "fake-gamma", name = "Gamma (fake)", kind = "fake", model = "fake-gamma", enabled = false),
            AgentConfig(id = "openai-slot", name = "OpenAI", kind = "openai", model = "gpt-4o-mini", enabled = false),
            AgentConfig(id = "anthropic-slot", name = "Anthropic Claude", kind = "anthropic", model = "claude-sonnet", enabled = false),
            AgentConfig(id = "gemini-slot", name = "Google Gemini", kind = "gemini", model = "gemini-flash", enabled = false),
            AgentConfig(id = "grok-slot", name = "xAI Grok", kind = "xai", model = "grok", enabled = false),
            AgentConfig(id = "ollama-slot", name = "Ollama / local", kind = "ollama", model = "local", enabled = false)
        )
    }
}
