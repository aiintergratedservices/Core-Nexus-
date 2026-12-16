package com.corenexus.mobile.orchestration

/**
 * Personal Cascade (MVP slice). Pure Kotlin mirror of cascade/src/cascade.ts;
 * keep the two in sync. Honesty rules: consumer apps are manual bridges and
 * are never auto-routed; quota caps are user/provider inputs (null = unknown,
 * never invented); savings are a labeled estimate.
 */
enum class ConnectorKind(val labelEn: String, val labelEs: String) {
    NATIVE_API("Native API", "API nativa"),
    MCP("MCP", "MCP"),
    GATEWAY("Gateway", "Puerta de enlace"),
    MANUAL_BRIDGE("Manual bridge", "Puente manual")
}

enum class BudgetMode(val labelEn: String, val labelEs: String) {
    FREE_ONLY("Free-only", "Solo gratis"),
    SMART("Smart", "Inteligente"),
    QUALITY("Quality", "Calidad"),
    PRIVATE("Private", "Privado")
}

data class CascadeLane(
    val id: String,
    val provider: String,
    val model: String,
    val connector: ConnectorKind,
    val freeTier: Boolean,
    val privateLane: Boolean,
    val usedToday: Int = 0,
    val dailyLimit: Int? = null,
    val resetsAtMs: Long? = null,
    val costTodayUsd: Double = 0.0,
    val proficiency: Map<String, Double> = emptyMap()
) {
    val usageRatio: Double?
        get() = dailyLimit?.takeIf { it > 0 }
            ?.let { (usedToday.toDouble() / it).coerceIn(0.0, 1.0) }
    val remaining: Int? get() = dailyLimit?.let { maxOf(0, it - usedToday) }
    val softStopped: Boolean get() = usageRatio?.let { it >= 0.8 && it < 1.0 } == true
    val hardStopped: Boolean get() = usageRatio?.let { it >= 1.0 } == true
    val autoRoutable: Boolean get() = connector != ConnectorKind.MANUAL_BRIDGE
}

object Cascade {
    fun defaultLanes(): List<CascadeLane> = listOf(
        CascadeLane("gemini", "Google Gemini", "flash-class (set model)",
            ConnectorKind.NATIVE_API, freeTier = true, privateLane = false,
            proficiency = mapOf("research" to 0.85, "general" to 0.85, "code" to 0.75)),
        CascadeLane("groq", "Groq", "set model",
            ConnectorKind.NATIVE_API, freeTier = true, privateLane = false,
            proficiency = mapOf("general" to 0.75, "copy" to 0.75)),
        CascadeLane("openrouter", "OpenRouter", "free models (set model)",
            ConnectorKind.NATIVE_API, freeTier = true, privateLane = false,
            proficiency = mapOf("general" to 0.75, "code" to 0.75)),
        CascadeLane("nvidia-nim", "NVIDIA NIM", "set model",
            ConnectorKind.NATIVE_API, freeTier = true, privateLane = false,
            proficiency = mapOf("code" to 0.8, "general" to 0.75)),
        CascadeLane("cloudflare", "Cloudflare Workers AI", "set model",
            ConnectorKind.NATIVE_API, freeTier = true, privateLane = false,
            proficiency = mapOf("general" to 0.65)),
        CascadeLane("claude-api", "Anthropic Claude", "set model",
            ConnectorKind.NATIVE_API, freeTier = false, privateLane = false,
            proficiency = mapOf("code" to 0.95, "copy" to 0.95, "general" to 0.95)),
        CascadeLane("openai-api", "OpenAI", "set model",
            ConnectorKind.NATIVE_API, freeTier = false, privateLane = false,
            proficiency = mapOf("code" to 0.9, "general" to 0.9, "voice" to 0.9)),
        CascadeLane("grok-api", "xAI Grok", "set model",
            ConnectorKind.NATIVE_API, freeTier = false, privateLane = false,
            proficiency = mapOf("research" to 0.85, "general" to 0.85)),
        CascadeLane("personal-gateway", "Your personal agent", "gateway agent",
            ConnectorKind.GATEWAY, freeTier = true, privateLane = true,
            proficiency = mapOf("general" to 0.8, "copy" to 0.8)),
        CascadeLane("mcp-assistant", "Assistant via MCP", "MCP connector",
            ConnectorKind.MCP, freeTier = true, privateLane = false,
            proficiency = mapOf("general" to 0.7)),
        CascadeLane("claude-app", "Claude app", "consumer app",
            ConnectorKind.MANUAL_BRIDGE, freeTier = true, privateLane = false),
        CascadeLane("chatgpt-app", "ChatGPT app", "consumer app",
            ConnectorKind.MANUAL_BRIDGE, freeTier = true, privateLane = false),
        CascadeLane("copilot-app", "Copilot app", "consumer app",
            ConnectorKind.MANUAL_BRIDGE, freeTier = true, privateLane = false)
    )

    private fun excluded(lane: CascadeLane, mode: BudgetMode, overrideSoftStop: Boolean): Boolean =
        !lane.autoRoutable || lane.hardStopped ||
            (lane.softStopped && mode != BudgetMode.QUALITY && !overrideSoftStop) ||
            (mode == BudgetMode.FREE_ONLY && !lane.freeTier) ||
            (mode == BudgetMode.PRIVATE && !lane.privateLane)

    /** Best lane for [task] under [mode], or null. Deterministic (id tie-break). */
    fun route(
        lanes: List<CascadeLane>, task: String, mode: BudgetMode,
        overrideSoftStop: Boolean = false, excludeLaneIds: Set<String> = emptySet()
    ): CascadeLane? = lanes
        .filter { it.id !in excludeLaneIds && !excluded(it, mode, overrideSoftStop) }
        .sortedWith(
            compareByDescending<CascadeLane> {
                (it.proficiency[task] ?: 0.5) * 100 +
                    (if (it.freeTier && mode != BudgetMode.QUALITY) 15 else 0) -
                    (it.usageRatio ?: 0.0) * 20
            }.thenBy { it.id }
        )
        .firstOrNull()

    /** Peer critique: critic is never the author; different provider preferred. */
    fun pickCritic(
        lanes: List<CascadeLane>, authorLaneId: String, task: String, mode: BudgetMode
    ): CascadeLane? {
        val author = lanes.firstOrNull { it.id == authorLaneId }
        val pool = lanes.filter { it.id != authorLaneId }
        return route(pool.filter { it.provider != author?.provider }, task, mode)
            ?: route(pool, task, mode)
    }

    /** Labeled estimate: tasks x subscription-equivalent price, minus paid spend. */
    fun estimatedSavedUsd(tasksDone: Int, paidSpendUsd: Double, perTaskUsd: Double): Double =
        Math.round((tasksDone * perTaskUsd - paidSpendUsd) * 100) / 100.0

    fun plainLanguage(text: String): String {
        var out = text
        for ((from, to) in listOf(
            "utilize" to "use", "approximately" to "about", "purchase" to "buy",
            "assist" to "help", "require" to "need", "sufficient" to "enough"
        )) out = out.replace(Regex("(?i)\\b$from\\b"), to)
        return out.split(Regex("(?<=[.!?])\\s+")).map { it.trim() }
            .filter { it.isNotEmpty() }.joinToString("\n")
    }

    fun readAloudSentences(text: String): List<String> =
        text.split(Regex("(?<=[.!?])\\s+")).map { it.trim() }.filter { it.isNotEmpty() }
}
