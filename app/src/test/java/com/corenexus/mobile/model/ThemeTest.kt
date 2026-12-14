package com.corenexus.mobile.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Theme consolidation (Dec 2026 UI redesign): exactly two themes exist,
 * the user picks System (default) / Light / Dark, and installs that saved
 * one of the six retired theme names migrate forward instead of breaking.
 * Pure JVM tests — no device needed.
 */
class ThemeTest {

    @Test
    fun exactlyTwoThemesExist() {
        assertEquals(2, NexusTheme.entries.size)
        assertEquals(listOf(NexusTheme.LIGHT, NexusTheme.DARK), NexusTheme.entries)
    }

    @Test
    fun lightThemeIsBlueMarbleLightAndDarkIsBlackAndRed() {
        assertEquals("Blue Marble · Light", NexusTheme.LIGHT.label)
        assertEquals("Black & Red Marble", NexusTheme.DARK.label)
        assertEquals(false, NexusTheme.LIGHT.isDark)
        assertEquals(true, NexusTheme.DARK.isDark)
    }

    @Test
    fun systemDefaultFollowsTheDevice() {
        assertEquals(NexusTheme.LIGHT, resolveTheme(ThemePreference.SYSTEM, systemDark = false))
        assertEquals(NexusTheme.DARK, resolveTheme(ThemePreference.SYSTEM, systemDark = true))
    }

    @Test
    fun explicitChoiceBeatsTheSystemSetting() {
        assertEquals(NexusTheme.LIGHT, resolveTheme(ThemePreference.LIGHT, systemDark = true))
        assertEquals(NexusTheme.DARK, resolveTheme(ThemePreference.DARK, systemDark = false))
    }

    @Test
    fun legacyLightFamilyMigratesToLight() {
        assertEquals(ThemePreference.LIGHT, migrateLegacyTheme("BLUE_MARBLE"))
        assertEquals(ThemePreference.LIGHT, migrateLegacyTheme("LIGHT"))
    }

    @Test
    fun legacyDarkFamilyMigratesToDark() {
        assertEquals(ThemePreference.DARK, migrateLegacyTheme("RED_MARBLE"))
        assertEquals(ThemePreference.DARK, migrateLegacyTheme("MIDNIGHT"))
        assertEquals(ThemePreference.DARK, migrateLegacyTheme("FOREST"))
        assertEquals(ThemePreference.DARK, migrateLegacyTheme("PURPLE_DREAM"))
    }

    @Test
    fun unknownOrMissingSavedValueFallsBackToSystemDefault() {
        assertEquals(ThemePreference.SYSTEM, migrateLegacyTheme(null))
        assertEquals(ThemePreference.SYSTEM, migrateLegacyTheme(""))
        assertEquals(ThemePreference.SYSTEM, migrateLegacyTheme("SOMETHING_ELSE"))
    }

    @Test
    fun currentPreferenceNamesRoundTrip() {
        assertEquals(ThemePreference.SYSTEM, migrateLegacyTheme("SYSTEM"))
        assertEquals(ThemePreference.LIGHT, migrateLegacyTheme("LIGHT"))
        assertEquals(ThemePreference.DARK, migrateLegacyTheme("DARK"))
    }

    @Test
    fun removedThemesNoLongerExistAsEnumEntries() {
        val names = NexusTheme.entries.map { it.name }.toSet()
        assertTrue("MIDNIGHT" !in names)
        assertTrue("FOREST" !in names)
        assertTrue("PURPLE_DREAM" !in names)
        assertTrue("BLUE_MARBLE" !in names)
        assertTrue("RED_MARBLE" !in names)
    }
}
