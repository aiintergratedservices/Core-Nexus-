package com.corenexus.mobile.orchestration

import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.AgentReply
import kotlinx.coroutines.delay
import kotlin.math.abs

/**
 * Single interface for every provider path (fake, direct key, or gateway).
 * Live network adapters are not connected in this alpha.
 */
interface ProviderAdapter {
    val kind: String
    suspend fun invoke(agent: AgentConfig, prompt: String, purpose: String): AgentReply
}

/**
 * Deterministic on-device provider for CI and offline demos.
 * Does not call the network and never requires secrets.
 */
class FakeProviderAdapter(
    private val latencyMs: Long = 80L
) : ProviderAdapter {
    override val kind: String = "fake"

    override suspend fun invoke(agent: AgentConfig, prompt: String, purpose: String): AgentReply {
        val started = System.currentTimeMillis()
        if (latencyMs > 0) delay(latencyMs)
        val seed = abs((agent.id + prompt + purpose).hashCode())
        val stance = when (seed % 3) {
            0 -> "agree with caution"
            1 -> "propose an alternative"
            else -> "request more constraints"
        }
        val summary = prompt.trim().take(160).ifBlank { "(empty prompt)" }
        val text = buildString {
            append(agent.name)
            append(" [").append(agent.model).append("] ")
            append(stance)
            append(" on: ")
            append(summary)
            append(". Purpose=")
            append(purpose.take(80))
            append(". (fake provider — not a live model)")
        }
        return AgentReply(
            agentId = agent.id,
            agentName = agent.name,
            text = text,
            status = "ok",
            elapsedMs = System.currentTimeMillis() - started
        )
    }
}

class ProviderRegistry(private val adapters: Map<String, ProviderAdapter>) {
    fun adapterFor(agent: AgentConfig): ProviderAdapter {
        return adapters[agent.kind]
            ?: error("No provider adapter registered for kind=${agent.kind}. Live providers are not connected in this alpha.")
    }

    companion object {
        fun default(): ProviderRegistry = ProviderRegistry(
            mapOf("fake" to FakeProviderAdapter())
        )
    }
}
