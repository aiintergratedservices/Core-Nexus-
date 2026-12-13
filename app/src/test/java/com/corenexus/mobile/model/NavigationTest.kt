package com.corenexus.mobile.model

import com.corenexus.mobile.ui.NexusDestination
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Navigation simplification (Dec 2026 UI redesign): five top-level
 * destinations. Gateway and Identity moved into the Agents tab and the
 * Voice page was removed (its toggles were local-only previews; real voice
 * consent lives in the Projects room). Pure JVM tests — no device needed.
 */
class NavigationTest {

    @Test
    fun exactlyFiveDestinationsExist() {
        assertEquals(5, NexusDestination.entries.size)
        assertEquals(
            listOf(
                NexusDestination.HOME,
                NexusDestination.ROOM,
                NexusDestination.PROJECTS,
                NexusDestination.AGENTS,
                NexusDestination.SETTINGS
            ),
            NexusDestination.entries
        )
    }

    @Test
    fun noTopLevelVoiceGatewayOrIdentityDestination() {
        val names = NexusDestination.entries.map { it.name }.toSet()
        assertTrue("VOICE" !in names)
        assertTrue("GATEWAY" !in names)
        assertTrue("IDENTITY" !in names)
        assertTrue("HOSTED" !in names)
    }

    @Test
    fun everyDestinationHasALabel() {
        NexusDestination.entries.forEach { destination ->
            assertTrue(destination.label.isNotBlank())
        }
        assertEquals("Projects", NexusDestination.PROJECTS.label)
        assertEquals("Room", NexusDestination.ROOM.label)
    }
}
