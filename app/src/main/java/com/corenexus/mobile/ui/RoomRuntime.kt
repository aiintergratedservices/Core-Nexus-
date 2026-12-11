package com.corenexus.mobile.ui

import android.content.Context
import com.corenexus.mobile.data.AgentConfigStore
import com.corenexus.mobile.data.ConvergenceLog
import com.corenexus.mobile.data.LocalRoomStore
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.RoomResult
import com.corenexus.mobile.orchestration.PanelOrchestrator

class RoomRuntime(context: Context) {
    val messages = LocalRoomStore(context)
    val agents = AgentConfigStore(context)
    val convergence = ConvergenceLog()

    fun orchestrator(): PanelOrchestrator = PanelOrchestrator { convergence.append(it) }

    suspend fun runPanel(prompt: String, includeCritique: Boolean): RoomResult {
        val result = orchestrator().runPanel(prompt, agents.load(), includeCritique)
        messages.appendMessage("You", prompt)
        result.replies.forEach { messages.appendMessage(it.agentName, it.text) }
        result.critiques.forEach { messages.appendMessage("Critique · ${it.agentName}", it.text) }
        messages.appendMessage("Synthesis", result.synthesis)
        if (result.unresolvedDisagreement) {
            messages.appendMessage("Note", "Unresolved disagreement remains visible.")
        }
        return result
    }

    fun loadAgents(): List<AgentConfig> = agents.load()

    fun setEnabled(id: String, enabled: Boolean): List<AgentConfig> = agents.setEnabled(id, enabled)

    fun events(): List<ConvergenceEvent> = convergence.snapshot()

    fun transcript(): List<String> = messages.messages().map { "${it.sender}: ${it.content}" }
}
