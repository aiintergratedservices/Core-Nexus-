package com.corenexus.mobile.ui

import android.content.Context
import com.corenexus.mobile.data.AgentConfigStore
import com.corenexus.mobile.data.ConvergenceLog
import com.corenexus.mobile.data.LocalRoomStore
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.RoomResult
import com.corenexus.mobile.orchestration.Orchestrator

/**
 * Process-scoped helpers used by the Compose shell.
 * The local panel path uses the fake provider only in this alpha.
 */
class RoomRuntime(context: Context) {
    val messages = LocalRoomStore(context)
    val agents = AgentConfigStore(context)
    val convergence = ConvergenceLog()

    fun orchestrator(): Orchestrator = Orchestrator(onEvent = { convergence.append(it) })

    suspend fun runPanel(prompt: String, includeCritique: Boolean): RoomResult {
        val result = orchestrator().runPanel(prompt, agents.load(), includeCritique)
        val lines = buildList {
            add("You: $prompt")
            result.replies.forEach { add("${it.agentName}: ${it.text}") }
            if (result.critiques.isNotEmpty()) {
                result.critiques.forEach { add("Critique · ${it.agentName}: ${it.text}") }
            }
            add("Synthesis: ${result.synthesis}")
            if (result.unresolvedDisagreement) add("Note: unresolved disagreement remains visible.")
        }
        lines.forEach { line -> messages.appendMessage("System", line) }
        return result
    }

    fun loadAgents(): List<AgentConfig> = agents.load()

    fun setEnabled(id: String, enabled: Boolean): List<AgentConfig> = agents.setEnabled(id, enabled)

    fun events(): List<ConvergenceEvent> = convergence.snapshot()
}
