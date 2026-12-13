package com.corenexus.mobile.model

/**
 * Theme preference and resolution. Pure Kotlin — no Android dependency —
 * so it is covered by JVM unit tests (ThemeTest).
 *
 * The app offers exactly two themes (NexusTheme.LIGHT / NexusTheme.DARK).
 * The user chooses System (default, follows the device), Light, or Dark.
 * Legacy values saved under the old six-theme enum are migrated forward
 * so an existing install never breaks or silently resets.
 */
enum class ThemePreference { SYSTEM, LIGHT, DARK }

/** Resolve a stored preference to a concrete theme. */
fun resolveTheme(preference: ThemePreference, systemDark: Boolean): NexusTheme =
    when (preference) {
        ThemePreference.LIGHT -> NexusTheme.LIGHT
        ThemePreference.DARK -> NexusTheme.DARK
        ThemePreference.SYSTEM -> if (systemDark) NexusTheme.DARK else NexusTheme.LIGHT
    }

/**
 * Migrate a previously saved theme name to a [ThemePreference].
 * Old six-theme names: BLUE_MARBLE and LIGHT were the light family;
 * RED_MARBLE, MIDNIGHT, FOREST and PURPLE_DREAM were dark. Unknown or
 * missing values fall back to SYSTEM (follow the device).
 */
fun migrateLegacyTheme(savedName: String?): ThemePreference =
    when (savedName) {
        "LIGHT", "DARK", "SYSTEM" -> ThemePreference.valueOf(savedName)
        "BLUE_MARBLE" -> ThemePreference.LIGHT
        "RED_MARBLE", "MIDNIGHT", "FOREST", "PURPLE_DREAM" -> ThemePreference.DARK
        else -> ThemePreference.SYSTEM
    }
