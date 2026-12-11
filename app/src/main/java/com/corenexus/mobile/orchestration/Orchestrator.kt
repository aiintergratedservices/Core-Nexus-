package com.corenexus.mobile.orchestration

import com.corenexus.mobile.data.AiProvider
import com.corenexus.mobile.data.ProviderRequest
import com.corenexus.mobile.data.ProviderResult

/**
 * Execution entry point. Single-agent today; [AgentSpec] and [AgentTurn] carry the
 * agent slot metadata that multi-agent turns will reuse without changing adapters.
 */
class Orchestrator {

    data class AgentSpec(
        val agentId: String,
        val displayName: String,
        val provider: AiProvider
    )

    data class AgentTurn(
        val agentId: String,
        val displayName: String,
        val providerId: String,
        val modelId: String,
        val result: ProviderResult
    )

    suspend fun runSingle(
        provider: AiProvider,
        request: ProviderRequest,
        agentId: String = "primary",
        displayName: String = provider.providerId
    ): AgentTurn = runAgent(AgentSpec(agentId, displayName, provider), request)

    suspend fun runAgent(spec: AgentSpec, request: ProviderRequest): AgentTurn {
        val outcome = spec.provider.complete(request)
        return AgentTurn(
            agentId = spec.agentId,
            displayName = spec.displayName,
            providerId = spec.provider.providerId,
            modelId = spec.provider.modelId,
            result = outcome
        )
    }
}
