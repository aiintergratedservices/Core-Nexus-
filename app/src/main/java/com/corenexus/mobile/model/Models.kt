package com.corenexus.mobile.model

data class AgentConfig(
    val id: String,
    val name: String,
    val kind: String,
    val baseUrl: String = "",
    val model: String = "fake-local",
    val enabled: Boolean = false
)

enum class NexusMode { PANEL, DEBATE }

/**
 * Exactly two app themes. LIGHT is blue marble with a white interior;
 * DARK is black stone with crimson marble veins. The four extra schemes
 * (MIDNIGHT, LIGHT "Clean Light", FOREST, PURPLE_DREAM) were removed in the
 * Dec 2026 UI redesign: they had no marble artwork and were near-duplicates
 * of each other and of the two marble themes. See model/Theme.kt for the
 * user-facing preference (System / Light / Dark) and legacy migration.
 */
enum class NexusTheme(val label: String, val isDark: Boolean) {
    LIGHT("Blue Marble · Light", false),
    DARK("Black & Red Marble", true)
}

data class AgentReply(
    val agentId: String,
    val agentName: String,
    val text: String,
    val status: String = "ok",
    val elapsedMs: Long = 0
)

data class RoomResult(
    val question: String,
    val replies: List<AgentReply>,
    val critiques: List<AgentReply>,
    val synthesis: String,
    val mode: NexusMode,
    val unresolvedDisagreement: Boolean = false
)

enum class ConvergencePhase {
    IDLE, QUEUED, RESPONDING, CRITIQUE, SYNTHESIS, COMPLETE, ERROR
}

data class ConvergenceEvent(
    val id: String,
    val phase: ConvergencePhase,
    val agentId: String? = null,
    val agentName: String? = null,
    val detail: String,
    val timestampMs: Long = System.currentTimeMillis()
)
