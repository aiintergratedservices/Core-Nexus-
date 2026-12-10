package com.corenexus.mobile.orchestration

import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.AgentReply
import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.ConvergencePhase
import com.corenexus.mobile.model.NexusMode
import com.corenexus.mobile.model.RoomResult
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import java.util.UUID

/**
 * Provider-neutral orchestration: parallel responses, optional critique, synthesis.
 * Emits Convergence events from real run phases only — never fabricated activity.
 */
class Orchestrator(
    private val registry: ProviderRegistry = ProviderRegistry.default(),
    private val onEvent: (ConvergenceEvent) -> Unit = {}
) {
    suspend fun runPanel(
        question: String,
        agents: List<AgentConfig>,
        includeCritique: Boolean = false
    ): RoomResult {
        val enabled = agents.filter { it.enabled }
        require(enabled.isNotEmpty()) { "At least one enabled agent is required" }
        val trimmed = question.trim()
        require(trimmed.isNotBlank()) { "Question must not be blank" }

        emit(ConvergencePhase.QUEUED, detail = "Queued ${enabled.size} agent(s) for panel")

        val replies = coroutineScope {
            enabled.map { agent ->
                async {
                    emit(
                        ConvergencePhase.RESPONDING,
                        agentId = agent.id,
                        agentName = agent.name,
                        detail = "${agent.name} responding"
                    )
                    runCatching {
                        registry.adapterFor(agent).invoke(agent, trimmed, purpose = "panel-response")
                    }.getOrElse { err ->
                        AgentReply(
                            agentId = agent.id,
                            agentName = agent.name,
                            text = "Error: ${err.message ?: "unknown"}",
                            status = "error",
                            elapsedMs = 0
                        )
                    }
                }
            }.awaitAll()
        }

        val critiques = if (includeCritique && replies.count { it.status == "ok" } >= 2) {
            emit(ConvergencePhase.CRITIQUE, detail = "Peer critique round")
            val peerContext = replies.joinToString("\n") { "${it.agentName}: ${it.text.take(200)}" }
            coroutineScope {
                enabled.map { agent ->
                    async {
                        runCatching {
                            registry.adapterFor(agent).invoke(
                                agent,
                                "Critique peers for: $trimmed\nPeers:\n$peerContext",
                                purpose = "panel-critique"
                            )
                        }.getOrElse { err ->
                            AgentReply(
                                agentId = agent.id,
                                agentName = agent.name,
                                text = "Critique error: ${err.message ?: "unknown"}",
                                status = "error",
                                elapsedMs = 0
                            )
                        }
                    }
                }.awaitAll()
            }
        } else {
            emptyList()
        }

        emit(ConvergencePhase.SYNTHESIS, detail = "Coordinator synthesis")
        val synthesis = synthesize(trimmed, replies, critiques)
        val disagreement = detectDisagreement(replies)

        emit(
            ConvergencePhase.COMPLETE,
            detail = if (disagreement) "Complete with unresolved disagreement" else "Complete"
        )

        return RoomResult(
            question = trimmed,
            replies = replies,
            critiques = critiques,
            synthesis = synthesis,
            mode = NexusMode.PANEL,
            unresolvedDisagreement = disagreement
        )
    }

    private fun synthesize(question: String, replies: List<AgentReply>, critiques: List<AgentReply>): String {
        val ok = replies.filter { it.status == "ok" }
        if (ok.isEmpty()) {
            return "No successful agent replies. Question was: ${question.take(200)}"
        }
        val body = ok.joinToString(" | ") { "${it.agentName}: ${it.text.take(120)}" }
        val critiqueNote = if (critiques.isNotEmpty()) {
            " Critique notes from ${critiques.size} agent(s)."
        } else {
            ""
        }
        return "Synthesis of ${ok.size} reply(ies). $body$critiqueNote"
    }

    private fun detectDisagreement(replies: List<AgentReply>): Boolean {
        val ok = replies.filter { it.status == "ok" }
        if (ok.size < 2) return false
        val stances = ok.map { reply ->
            when {
                reply.text.contains("alternative", ignoreCase = true) -> "alt"
                reply.text.contains("constraints", ignoreCase = true) -> "more"
                else -> "agree"
            }
        }.toSet()
        return stances.size > 1
    }

    private fun emit(
        phase: ConvergencePhase,
        agentId: String? = null,
        agentName: String? = null,
        detail: String
    ) {
        onEvent(
            ConvergenceEvent(
                id = UUID.randomUUID().toString(),
                phase = phase,
                agentId = agentId,
                agentName = agentName,
                detail = detail
            )
        )
    }
}
