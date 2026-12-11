package com.corenexus.mobile.model

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DecisionBriefTest {
    @Test
    fun briefNamesEverySuccessfulAgentAndRefusesToDecide() {
        val text = DecisionBrief.format(
            question = "Should we delay the launch?",
            replies = listOf(
                AgentReply("a", "Alpha", "Ship a smaller scope", status = "ok"),
                AgentReply("b", "Beta", "Delay two weeks", status = "ok"),
                AgentReply("c", "Gamma", "failed", status = "error")
            ),
            unresolvedDisagreement = true
        )
        assertTrue(text.startsWith("Decision brief"))
        assertTrue(text.contains("Alpha"))
        assertTrue(text.contains("Beta"))
        assertFalse(text.contains("Gamma"))
        assertTrue(text.contains("Unresolved"))
        assertTrue(text.contains("Agents do not decide"))
    }
}
