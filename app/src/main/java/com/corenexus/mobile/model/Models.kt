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

enum class NexusTheme(val label: String, val isDark: Boolean) {
    BLUE_MARBLE("Blue & White Marble", false),
    RED_MARBLE("Red & Black Marble", true),
    MIDNIGHT("Midnight", true),
    LIGHT("Clean Light", false),
    FOREST("Forest", true),
    PURPLE_DREAM("Purple Dream", true)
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
