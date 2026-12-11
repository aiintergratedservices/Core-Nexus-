package com.corenexus.mobile.ui

import android.content.Context
import com.corenexus.mobile.data.AgentConfigStore
import com.corenexus.mobile.data.GatewayContribution
import com.corenexus.mobile.data.GatewayRosterInvoker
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
    private val gatewayRoster = GatewayRosterInvoker(context)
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

    suspend fun runAuthorizedAgents(prompt: String, projectId: String, purpose: String): List<GatewayContribution> {
        require(prompt.isNotBlank() && prompt.length <= 4_000) { "Enter a task within the 4,000-character limit." }
        require(projectId.isNotBlank() && purpose.isNotBlank()) { "Enter the exact project ID and task purpose approved in each agent grant." }
        val contributions = gatewayRoster.invokeAll(prompt, projectId, purpose)
        if (contributions.isEmpty()) return contributions
        messages.appendMessage("You", prompt)
        contributions.forEach { contribution ->
            val body = if (contribution.status == "ok") contribution.output
                else "[${contribution.status}] ${contribution.output}"
            messages.appendMessage(contribution.displayName, body)
        }
        return contributions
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
