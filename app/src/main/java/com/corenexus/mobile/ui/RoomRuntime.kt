package com.corenexus.mobile.ui

import android.content.Context
import com.corenexus.mobile.data.AgentConfigStore
import com.corenexus.mobile.data.ConvergenceLog
import com.corenexus.mobile.data.LocalRoomStore
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.DecisionBrief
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
    var lastBrief: String = ""
        private set

    fun orchestrator(): Orchestrator = Orchestrator(onEvent = { convergence.append(it) })

    suspend fun runPanel(prompt: String, includeCritique: Boolean): RoomResult {
        val result = orchestrator().runPanel(prompt, agents.load(), includeCritique)
        lastBrief = DecisionBrief.format(result.question, result.replies, result.unresolvedDisagreement)
        messages.appendMessage("You", prompt)
        result.replies.forEach { messages.appendMessage(it.agentName, it.text) }
        result.critiques.forEach { messages.appendMessage("Critique · ${it.agentName}", it.text) }
        messages.appendMessage("Synthesis", result.synthesis)
        messages.appendMessage("Decision brief", lastBrief)
        return result
    }

    fun recordOwner(choice: String) {
        val allowed = setOf("Accept", "Revise", "Reject")
        require(choice in allowed) { "Owner choice must be Accept, Revise, or Reject" }
        messages.appendMessage("Owner", "$choice. This is the human decision. Agents do not decide.")
    }

    fun loadAgents(): List<AgentConfig> = agents.load()

    fun setEnabled(id: String, enabled: Boolean): List<AgentConfig> = agents.setEnabled(id, enabled)

    fun events(): List<ConvergenceEvent> = convergence.snapshot()
}
