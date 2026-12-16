package com.corenexus.mobile.orchestration

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CascadeTest {
    @Test fun manualBridgesNeverAutoRouted() {
        val lanes = Cascade.defaultLanes()
        assertTrue(lanes.filter { it.connector == ConnectorKind.MANUAL_BRIDGE }
            .none { it.autoRoutable })
        val onlyApp = lanes.filter { it.id == "claude-app" }
        assertNull(Cascade.route(onlyApp, "general", BudgetMode.QUALITY))
    }

    @Test fun freeOnlyAndPrivateModes() {
        val lanes = Cascade.defaultLanes()
        val free = Cascade.route(lanes, "code", BudgetMode.FREE_ONLY)
        assertTrue(free!!.freeTier)
        val priv = Cascade.route(lanes, "general", BudgetMode.PRIVATE)
        assertEquals("personal-gateway", priv!!.id)
    }

    @Test fun softStopAt80Percent() {
        val tired = CascadeLane("tired", "P", "m", ConnectorKind.NATIVE_API,
            freeTier = true, privateLane = false, usedToday = 85, dailyLimit = 100,
            proficiency = mapOf("general" to 0.95))
        val fresh = tired.copy(id = "fresh", usedToday = 10,
            proficiency = mapOf("general" to 0.6))
        assertTrue(tired.softStopped)
        assertEquals(15, tired.remaining)
        assertEquals("fresh",
            Cascade.route(listOf(tired, fresh), "general", BudgetMode.SMART)!!.id)
        assertEquals("tired", Cascade.route(
            listOf(tired, fresh), "general", BudgetMode.SMART, overrideSoftStop = true)!!.id)
    }

    @Test fun criticIsNeverAuthor() {
        val lanes = Cascade.defaultLanes()
        val critic = Cascade.pickCritic(lanes, "gemini", "general", BudgetMode.FREE_ONLY)
        assertTrue(critic != null && critic.id != "gemini")
    }

    @Test fun savingsEstimateAndPlainLanguage() {
        assertEquals(0.3, Cascade.estimatedSavedUsd(2, 0.5, 0.4), 0.001)
        assertEquals("use this to buy about enough.",
            Cascade.plainLanguage("Utilize this to purchase approximately enough."))
        assertEquals(listOf("One.", "Two?"), Cascade.readAloudSentences("One. Two?"))
    }

    @Test fun noInventedQuotasInCatalog() {
        assertTrue(Cascade.defaultLanes().all { it.dailyLimit == null })
    }
}
