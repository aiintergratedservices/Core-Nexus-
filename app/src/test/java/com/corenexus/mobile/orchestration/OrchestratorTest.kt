package com.corenexus.mobile.orchestration

import com.corenexus.mobile.data.AiProvider
import com.corenexus.mobile.data.ProviderRequest
import com.corenexus.mobile.data.ProviderResult
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.ConvergencePhase
import com.corenexus.mobile.model.NexusMode
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OrchestratorTest {
    private val alpha = AgentConfig("fake-alpha", "Alpha (fake)", "fake", model = "fake-alpha", enabled = true)
    private val beta = AgentConfig("fake-beta", "Beta (fake)", "fake", model = "fake-beta", enabled = true)
    private val off = AgentConfig("fake-gamma", "Gamma (fake)", "fake", model = "fake-gamma", enabled = false)

    @Test
    fun panelKeepsAttributionAndEmitsRealPhases() = runTest {
        val phases = mutableListOf<ConvergencePhase>()
        val orchestrator = PanelOrchestrator(
            ProviderRegistry(mapOf("fake" to FakeProviderAdapter(latencyMs = 0)))
        ) { phases.add(it.phase) }

        val result = orchestrator.runPanel("Plan the launch checklist", listOf(alpha, beta, off))

        assertEquals(NexusMode.PANEL, result.mode)
        assertEquals(2, result.replies.size)
        assertEquals(setOf("fake-alpha", "fake-beta"), result.replies.map { it.agentId }.toSet())
        assertTrue(result.replies.all { it.status == "ok" && it.text.contains("fake provider") })
        assertTrue(result.synthesis.startsWith("Synthesis of 2"))
        assertEquals(ConvergencePhase.QUEUED, phases.first())
        assertEquals(ConvergencePhase.COMPLETE, phases.last())
        assertTrue(phases.contains(ConvergencePhase.RESPONDING))
        assertTrue(phases.contains(ConvergencePhase.SYNTHESIS))
        assertFalse(phases.contains(ConvergencePhase.CRITIQUE))
    }

    @Test
    fun critiqueRoundRunsWhenRequested() = runTest {
        val phases = mutableListOf<ConvergencePhase>()
        val orchestrator = PanelOrchestrator(
            ProviderRegistry(mapOf("fake" to FakeProviderAdapter(latencyMs = 0)))
        ) { phases.add(it.phase) }

        val result = orchestrator.runPanel("Compare two approaches", listOf(alpha, beta), includeCritique = true)

        assertEquals(2, result.critiques.size)
        assertTrue(phases.contains(ConvergencePhase.CRITIQUE))
    }

    @Test(expected = IllegalArgumentException::class)
    fun blankQuestionIsRejected() = runTest {
        PanelOrchestrator(ProviderRegistry(mapOf("fake" to FakeProviderAdapter(0)))).runPanel("   ", listOf(alpha))
    }

    @Test(expected = IllegalArgumentException::class)
    fun disabledOnlyRosterIsRejected() = runTest {
        PanelOrchestrator(ProviderRegistry(mapOf("fake" to FakeProviderAdapter(0)))).runPanel("hello", listOf(off))
    }

    @Test
    fun liveSingleProviderTurnPreservesAttributionAndResult() = runTest {
        val provider = object : AiProvider {
            override val providerId = "test-provider"
            override val modelId = "test-model"
            override suspend fun complete(request: ProviderRequest): ProviderResult {
                assertEquals("hello provider", request.prompt)
                return ProviderResult.Success(
                    providerId = providerId,
                    modelId = modelId,
                    elapsedMs = 12,
                    text = "live adapter result"
                )
            }
        }

        val turn = Orchestrator().runSingle(
            provider = provider,
            request = ProviderRequest("test-key", "hello provider"),
            agentId = "agent-123",
            displayName = "Personal Assistant"
        )

        assertEquals("agent-123", turn.agentId)
        assertEquals("Personal Assistant", turn.displayName)
        assertEquals("test-provider", turn.providerId)
        assertEquals("test-model", turn.modelId)
        assertTrue(turn.result is ProviderResult.Success)
        assertEquals("live adapter result", (turn.result as ProviderResult.Success).text)
    }

}
