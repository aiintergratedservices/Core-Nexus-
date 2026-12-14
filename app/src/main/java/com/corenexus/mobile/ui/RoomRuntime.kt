package com.corenexus.mobile.ui

import android.content.Context
import com.corenexus.mobile.data.AgentConfigStore
import com.corenexus.mobile.data.ConvergenceLog
import com.corenexus.mobile.data.LocalRoomStore
import com.corenexus.mobile.data.ProviderRegistry
import com.corenexus.mobile.data.ProviderClient
import com.corenexus.mobile.data.ProviderRequest
import com.corenexus.mobile.data.ProviderResult
import com.corenexus.mobile.data.SecretVault
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.DecisionBrief
import com.corenexus.mobile.model.RoomResult
import com.corenexus.mobile.model.ConvergencePhase
import java.util.UUID
import com.corenexus.mobile.orchestration.Orchestrator

/**
 * Process-scoped helpers used by the Compose shell.
 * The local panel path uses the fake provider only in this alpha.
 */
class RoomRuntime(context: Context) {
    private val appContext = context.applicationContext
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


    /**
     * Optional direct-provider fallback for users who have not connected a personal gateway.
     * The OpenAI key remains in Android Keystore and is sent only to OpenAI over HTTPS.
     */
    suspend fun runOpenAi(prompt: String): ProviderResult =
        runProvider(prompt, ProviderClient.PROVIDER_ID)

    suspend fun runProvider(prompt: String, providerId: String): ProviderResult =
        runProviders(prompt, setOf(providerId)).single().result

    /**
     * Explicit direct-provider fallback. Selected providers execute concurrently.
     * All credentials remain in Android Keystore and are sent only to their provider over HTTPS.
     */
    suspend fun runProviders(
        prompt: String,
        providerIds: Set<String>
    ): List<Orchestrator.AgentTurn> {
        val trimmed = prompt.trim()
        require(trimmed.isNotBlank()) { "Question must not be blank" }
        require(providerIds.isNotEmpty()) { "Select at least one provider" }
        require(providerIds.size <= 8) { "Select no more than eight providers" }

        val configured = providerIds.map { providerId ->
            ProviderRegistry.providers.firstOrNull { it.provider.providerId == providerId }
                ?: throw IllegalArgumentException("Unsupported direct provider: $providerId")
        }
        val vault = SecretVault(appContext)
        val invocations = configured.map { provider ->
            val key = vault.get(provider.keyId)?.takeIf { it.isNotBlank() }
                ?: throw IllegalStateException(
                    "Save a ${provider.displayName} key in Settings > Key Vault first, or use a connected personal gateway."
                )
            Orchestrator.ProviderInvocation(
                provider = provider.provider,
                request = ProviderRequest(apiKey = key, prompt = trimmed),
                agentId = "${provider.provider.providerId}-direct",
                displayName = provider.displayName
            )
        }

        messages.appendMessage("You", trimmed)
        convergence.append(
            ConvergenceEvent(
                id = UUID.randomUUID().toString(),
                phase = ConvergencePhase.QUEUED,
                detail = "Queued ${invocations.size} direct provider(s) in parallel"
            )
        )
        invocations.forEach { invocation ->
            convergence.append(
                ConvergenceEvent(
                    id = UUID.randomUUID().toString(),
                    phase = ConvergencePhase.RESPONDING,
                    agentId = invocation.agentId,
                    agentName = invocation.displayName,
                    detail = "${invocation.displayName} responding"
                )
            )
        }

        val turns = orchestrator().runMany(invocations)
        turns.forEach { turn ->
            when (val result = turn.result) {
                is ProviderResult.Success -> {
                    messages.appendMessage(turn.displayName, result.text)
                    convergence.append(
                        ConvergenceEvent(
                            id = UUID.randomUUID().toString(),
                            phase = ConvergencePhase.COMPLETE,
                            agentId = turn.agentId,
                            agentName = turn.displayName,
                            detail = "${turn.displayName} response received"
                        )
                    )
                }
                is ProviderResult.Error -> {
                    messages.appendMessage("${turn.displayName} error", result.message)
                    convergence.append(
                        ConvergenceEvent(
                            id = UUID.randomUUID().toString(),
                            phase = ConvergencePhase.ERROR,
                            agentId = turn.agentId,
                            agentName = turn.displayName,
                            detail = "${turn.displayName} request failed: ${result.code}"
                        )
                    )
                }
            }
        }
        val succeeded = turns.count { it.result is ProviderResult.Success }
        convergence.append(
            ConvergenceEvent(
                id = UUID.randomUUID().toString(),
                phase = if (succeeded == turns.size) ConvergencePhase.COMPLETE else ConvergencePhase.ERROR,
                detail = "Parallel provider run finished: $succeeded of ${turns.size} succeeded"
            )
        )
        return turns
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
