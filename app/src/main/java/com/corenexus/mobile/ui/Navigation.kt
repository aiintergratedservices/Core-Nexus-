package com.corenexus.mobile.ui

/**
 * The app's top-level destinations. Exactly five: the Dec 2026 UI redesign
 * folded Gateway and Identity into the Agents tab (they are agent concerns,
 * not top-level destinations) and removed the Voice page, whose toggles were
 * local-only previews — the real per-participant voice consent lives in the
 * Projects room. Hosted was renamed Projects: users think "my projects".
 *
 * Pure Kotlin (no Compose dependency) so the five-destination invariant is
 * covered by JVM unit tests (NavigationTest).
 */
enum class NexusDestination(val label: String) {
    HOME("Home"),
    ROOM("Room"),
    PROJECTS("Projects"),
    AGENTS("Agents"),
    SETTINGS("Settings")
}
