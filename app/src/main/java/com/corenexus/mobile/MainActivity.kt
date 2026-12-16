package com.corenexus.mobile

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import com.corenexus.mobile.data.GatewayContribution
import com.corenexus.mobile.data.ProviderResult
import com.corenexus.mobile.data.ProviderClient
import com.corenexus.mobile.data.ProviderRegistry
import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.data.GatewayClient
import com.corenexus.mobile.data.GatewayDiscovery
import com.corenexus.mobile.data.GatewayConnectionStore
import com.corenexus.mobile.data.GatewayRosterInvoker
import com.corenexus.mobile.data.SavedGatewayConnection
import com.corenexus.mobile.data.gatewayTokenKey
import com.corenexus.mobile.data.SecretVault
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.AgentIdentity
import com.corenexus.mobile.model.IdentityDesigner
import com.corenexus.mobile.model.IdentityForm
import com.corenexus.mobile.model.IdentityPalette
import com.corenexus.mobile.model.ConvergencePhase
import com.corenexus.mobile.model.NexusTheme
import com.corenexus.mobile.model.ThemePreference
import com.corenexus.mobile.model.migrateLegacyTheme
import com.corenexus.mobile.model.resolveTheme
import com.corenexus.mobile.ui.CascadeSection
import com.corenexus.mobile.ui.HostedCollaborationScreen
import com.corenexus.mobile.ui.KeyVaultPanel
import com.corenexus.mobile.ui.NexusDestination
import com.corenexus.mobile.ui.RoomRuntime
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val Deep = Color(0xFF102B49)
private val Gold = Color(0xFFFFD36A)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { NexusApp() }
    }
}

private const val UI_PREFS = "core_nexus_ui"
private const val KEY_THEME = "theme_v1"

/**
 * Theme preference (System / Light / Dark). Old installs stored one of the
 * six retired theme names; [migrateLegacyTheme] maps them forward so an
 * existing install never breaks. Fresh installs default to SYSTEM.
 */
private fun loadThemePreference(context: Context): ThemePreference {
    val saved = context.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).getString(KEY_THEME, null)
    return migrateLegacyTheme(saved)
}

private fun saveThemePreference(context: Context, preference: ThemePreference) {
    context.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).edit().putString(KEY_THEME, preference.name).apply()
}

private fun themeColors(theme: NexusTheme): ColorScheme = when (theme) {
    // LIGHT: blue marble with a white interior — blue primary, white surfaces.
    NexusTheme.LIGHT -> lightColorScheme(primary = Color(0xFF1D4ED8), background = Color(0xFFF4F7FC), surface = Color.White)
    // DARK: black stone with crimson marble veins (the former RED_MARBLE).
    NexusTheme.DARK -> darkColorScheme(primary = Color(0xFFFF6666), background = Color(0xFF160E14), surface = Color(0xFF251820))
}

@Composable
private fun MarbleBackdrop(theme: NexusTheme, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val light = theme == NexusTheme.LIGHT
        val base = if (light) {
            // Pale blue marble: blue stone stays dominant, veins restrained.
            listOf(Color(0xFFEAF3FF), Color(0xFFD6E7FF), Color(0xFFBFD9FF), Color(0xFFEAF3FF))
        } else {
            listOf(Color(0xFF08090D), Color(0xFF190B12), Color(0xFF260D17), Color(0xFF08090D))
        }
        drawRect(
            brush = Brush.linearGradient(
                colors = base,
                start = Offset(0f, 0f),
                end = Offset(size.width, size.height)
            )
        )
        val vein = if (light) Color(0xFF2F6FED) else Color(0xFFB71935)
        val highlight = if (light) Color(0xFF7FB2FF) else Color(0xFFFF5267)
        val mainAlpha = if (light) 0.20f else 0.34f
        val thin = if (light) 1.15.dp.toPx() else 1.8.dp.toPx()
        val glow = if (light) 3.5.dp.toPx() else 4.5.dp.toPx()

        fun drawVein(points: List<Offset>, color: Color, width: Float, alpha: Float) {
            if (points.size != 4) return
            val path = androidx.compose.ui.graphics.Path().apply {
                moveTo(points[0].x * size.width, points[0].y * size.height)
                cubicTo(
                    points[1].x * size.width, points[1].y * size.height,
                    points[2].x * size.width, points[2].y * size.height,
                    points[3].x * size.width, points[3].y * size.height
                )
            }
            drawPath(
                path = path,
                color = color.copy(alpha = alpha * 0.42f),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = glow, cap = StrokeCap.Round)
            )
            drawPath(
                path = path,
                color = color.copy(alpha = alpha),
                style = androidx.compose.ui.graphics.drawscope.Stroke(width = width, cap = StrokeCap.Round)
            )
        }

        // Sparse, irregular mineral seams: light blue stays dominant with
        // restrained blue veining; the dark finish uses stronger crimson
        // fractures over black.
        drawVein(listOf(Offset(-0.08f, 0.19f), Offset(0.22f, 0.12f), Offset(0.31f, 0.36f), Offset(0.58f, 0.29f)), vein, thin, mainAlpha)
        drawVein(listOf(Offset(0.48f, -0.06f), Offset(0.43f, 0.19f), Offset(0.72f, 0.25f), Offset(1.08f, 0.43f)), highlight, thin, mainAlpha * 0.78f)
        drawVein(listOf(Offset(-0.04f, 0.72f), Offset(0.19f, 0.59f), Offset(0.33f, 0.86f), Offset(0.63f, 1.08f)), vein, thin, mainAlpha * 0.72f)
        drawVein(listOf(Offset(0.68f, 0.55f), Offset(0.79f, 0.43f), Offset(0.83f, 0.69f), Offset(1.08f, 0.77f)), highlight, thin, mainAlpha * 0.9f)
        drawVein(listOf(Offset(0.12f, 1.08f), Offset(0.31f, 0.82f), Offset(0.44f, 0.91f), Offset(0.55f, 1.08f)), vein, thin * 0.72f, mainAlpha * 0.5f)
        drawVein(listOf(Offset(0.92f, -0.08f), Offset(0.79f, 0.08f), Offset(0.93f, 0.17f), Offset(1.08f, 0.22f)), vein, thin * 0.7f, mainAlpha * 0.55f)
    }
}

@Composable
private fun NexusApp() {
    val context = LocalContext.current
    // Stored as a String name so rememberSaveable survives rotation/process death.
    var destinationName by rememberSaveable { mutableStateOf(NexusDestination.HOME.name) }
    val destination = NexusDestination.valueOf(destinationName)
    var themePreference by remember { mutableStateOf(loadThemePreference(context)) }
    val theme = resolveTheme(themePreference, isSystemInDarkTheme())
    var identity by remember { mutableStateOf(AgentIdentity.load(context)) }
    val runtime = remember(context) { RoomRuntime(context) }
    val scheme = themeColors(theme)
    MaterialTheme(colorScheme = scheme) {
        Scaffold(
            bottomBar = {
                NavigationBar {
                    NexusDestination.entries.forEach { item ->
                        NavigationBarItem(
                            selected = destination == item,
                            onClick = { destinationName = item.name },
                            icon = {
                                Icon(
                                    when (item) {
                                        NexusDestination.HOME -> Icons.Default.Home
                                        NexusDestination.ROOM -> Icons.Default.Groups
                                        NexusDestination.PROJECTS -> Icons.Default.Folder
                                        NexusDestination.AGENTS -> Icons.Default.Psychology
                                        NexusDestination.SETTINGS -> Icons.Default.Settings
                                    },
                                    contentDescription = item.label
                                )
                            },
                            label = { Text(item.label) }
                        )
                    }
                }
            }
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                MarbleBackdrop(theme, Modifier.matchParentSize())
                when (destination) {
                    NexusDestination.HOME -> HomeScreen(onOpen = { destinationName = it.name })
                    NexusDestination.ROOM -> CollectiveScreen(runtime)
                    NexusDestination.PROJECTS -> HostedCollaborationScreen()
                    NexusDestination.AGENTS -> AgentsScreen(runtime, identity) { next -> identity = next; AgentIdentity.save(context, next) }
                    NexusDestination.SETTINGS -> SettingsScreen(preference = themePreference, onPreference = {
                        themePreference = it
                        saveThemePreference(context, it)
                    }, onOpen = { destinationName = it.name })
                }
            }
        }
    }
}

@Composable
private fun PageColumn(title: String, subtitle: String, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text("CORE NEXUS 6.0", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
        Text(title, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
        Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onBackground)
        content()
    }
}

@Composable
private fun Panel(title: String, body: String) {
    Card(shape = RoundedCornerShape(20.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
            Text(body, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun HomeScreen(onOpen: (NexusDestination) -> Unit) = PageColumn(
    "One conversation. Infinite possibilities.",
    "People stay in charge. Agents answer in the open. Disagreement stays visible."
) {
    Box(
        Modifier.fillMaxWidth().height(150.dp).background(
            Brush.radialGradient(listOf(Color(0xFF79C8FF), Deep, Color(0xFF07182C)), radius = 550f),
            RoundedCornerShape(26.dp)
        ),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Default.AllInclusive, null, tint = Gold, modifier = Modifier.size(58.dp))
            Text("CONVERGENCE", color = Color.White, fontWeight = FontWeight.Bold)
            Text("Contributions converge here", color = Color.White.copy(alpha = .8f))
        }
    }
    Panel("What you can do now", "Run a local multi-agent panel offline, record Accept, Revise, or Reject, and connect compatible personal-agent gateways. Owner-approved agents can contribute to a local room in parallel.")
    Button(onClick = { onOpen(NexusDestination.ROOM) }, modifier = Modifier.fillMaxWidth()) { Text("Open collaboration room") }
    Button(onClick = { onOpen(NexusDestination.AGENTS) }, modifier = Modifier.fillMaxWidth()) { Text("Your agents and AI identity") }
    OutlinedButton(onClick = { onOpen(NexusDestination.PROJECTS) }, modifier = Modifier.fillMaxWidth()) { Text("Open hosted projects") }
    OutlinedButton(onClick = { onOpen(NexusDestination.SETTINGS) }, modifier = Modifier.fillMaxWidth()) { Text("Theme and provider key") }
}

@Composable
private fun CollectiveScreen(runtime: RoomRuntime) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val messages = remember { mutableStateListOf<String>().apply { addAll(runtime.messages.loadMessages()) } }
    val events = remember { mutableStateListOf<String>() }
    val savedGatewayConnections = remember(context) { GatewayConnectionStore(context).load() }
    val authorizedGatewayConnections = savedGatewayConnections.filter {
        it.grantId.isNotBlank() && it.projectId.isNotBlank() && it.purpose.isNotBlank()
    }
    val activeGatewayScope = authorizedGatewayConnections.firstOrNull()
    val matchingGatewayConnections = if (activeGatewayScope == null) emptyList() else authorizedGatewayConnections.filter {
        it.projectId == activeGatewayScope.projectId && it.purpose == activeGatewayScope.purpose
    }
    val matchingGatewayCount = matchingGatewayConnections.size
    val directProviders = ProviderRegistry.providers
    var selectedDirectProviderIds by remember { mutableStateOf(setOf(ProviderClient.PROVIDER_ID)) }
    var agentContributions by remember {
        mutableStateOf(matchingGatewayConnections.map { GatewayContribution(it.gatewayId, it.displayName, "ready", "") })
    }
    var remoteRunning by remember { mutableStateOf(false) }
    var prompt by remember { mutableStateOf("") }
    var critique by rememberSaveable { mutableStateOf(false) }
    var running by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var status by remember { mutableStateOf<String?>(null) }
    var phase by remember { mutableStateOf(ConvergencePhase.IDLE) }
    // The collaboration hub shows the whole team: connected personal agents
    // plus the enabled on-device panel agents.
    val localBeamAgents = remember { runtime.loadAgents().filter { it.enabled } }
    val beamContributions = agentContributions + localBeamAgents
        .filter { local -> agentContributions.none { it.gatewayId == local.id } }
        .map { GatewayContribution(it.id, it.name, "ready", "") }

    PageColumn(
        "Shared project room",
        "Run the on-device panel and invite owner-approved personal agents connected through the Universal Gateway."
    ) {
        Panel("Convergence", "Phase: ${phase.name}. Local and connected-agent contributions are attributed.")
        AgentBeamVisualization(beamContributions, remoteRunning)
        if (events.isEmpty()) {
            Text("No orchestration events yet.", style = MaterialTheme.typography.bodyMedium)
        } else {
            events.takeLast(8).forEach { line -> Text(line, style = MaterialTheme.typography.bodySmall) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        status?.let { Text(it, color = MaterialTheme.colorScheme.primary) }
        if (messages.isEmpty()) {
            Text("No local messages yet.", style = MaterialTheme.typography.bodyMedium)
        } else {
            messages.takeLast(12).forEach { message ->
                Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Text(message, Modifier.padding(12.dp))
                }
            }
        }
        OutlinedTextField(
            value = prompt,
            onValueChange = { prompt = it.take(4000) },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Ask the enabled agents") },
            minLines = 2,
            enabled = !running
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Include critique in local panel", modifier = Modifier.weight(1f))
            Switch(checked = critique, onCheckedChange = { critique = it }, enabled = !running)
        }
        Button(
            onClick = {
                val asked = prompt.trim()
                running = true
                error = null
                scope.launch {
                    try {
                        runtime.runPanel(asked, critique)
                        messages.clear()
                        messages.addAll(runtime.messages.loadMessages())
                        events.clear()
                        events.addAll(runtime.events().map { "${it.phase.name}: ${it.detail}" })
                        phase = runtime.convergence.currentPhase()
                        status = "Local agent panel complete."
                        prompt = ""
                    } catch (err: Exception) {
                        error = err.message ?: "Panel failed"
                        phase = ConvergencePhase.ERROR
                    } finally {
                        running = false
                    }
                }
            },
            enabled = prompt.isNotBlank() && !running,
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (running) "Running local panel..." else "Run local panel") }

        HorizontalDivider()
        Text("Personal agents", fontWeight = FontWeight.Bold)
        if (activeGatewayScope == null) {
            Text("No saved personal-agent task grants yet. Connect agents and create or register grants on the Agents tab.", style = MaterialTheme.typography.bodySmall)
        } else {
            Panel(
                "Authorized project scope",
                "Project: ${activeGatewayScope.projectId}\nTask: ${activeGatewayScope.purpose}\nMatching agents: ${matchingGatewayCount}\nOther grants for different scopes will not be called."
            )
        }
        Button(
            onClick = {
                val asked = prompt.trim()
                val scopeGrant = activeGatewayScope
                val authorizedForThisRound = matchingGatewayConnections
                agentContributions = authorizedForThisRound.map {
                    GatewayContribution(it.gatewayId, it.displayName, "working", "")
                }
                remoteRunning = true
                running = true
                error = null
                status = null
                scope.launch {
                    try {
                        runtime.messages.appendMessage("You", asked)
                        val results = GatewayRosterInvoker(context).invokeAll(
                            asked,
                            scopeGrant?.projectId.orEmpty(),
                            scopeGrant?.purpose.orEmpty()
                        )
                        agentContributions = results
                        results.forEach { contribution ->
                            val content = if (contribution.status == "ok") contribution.output
                                else "${contribution.status.uppercase()}: ${contribution.output}"
                            runtime.messages.appendMessage(contribution.displayName, content)
                        }
                        messages.clear()
                        messages.addAll(runtime.messages.loadMessages())
                        events.clear()
                        events.addAll(results.map { "${it.displayName}: ${it.status}" })
                        phase = ConvergencePhase.COMPLETE
                        prompt = ""
                        val completed = results.count { it.status == "ok" }
                        val skipped = results.count { it.status == "skipped" }
                        val failed = results.count { it.status == "error" }
                        status = "Personal-agent round complete: $completed succeeded, $failed failed, $skipped skipped."
                    } catch (err: Exception) {
                        error = err.message ?: "Personal-agent round failed"
                        agentContributions = authorizedForThisRound.map {
                            GatewayContribution(it.gatewayId, it.displayName, "error", error.orEmpty())
                        }
                        phase = ConvergencePhase.ERROR
                    } finally {
                        remoteRunning = false
                        running = false
                    }
                }
            },
            enabled = activeGatewayScope != null && matchingGatewayCount > 0 && prompt.isNotBlank() && !running,
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (running) "Personal agents responding..." else "Invite authorized personal agents") }

        Text("Optional direct-provider fallback", fontWeight = FontWeight.Bold)
        Text(
            "Choose one or more configured providers. Save each key in Settings > Key Vault. Owner-approved personal gateways remain the preferred path.",
            style = MaterialTheme.typography.bodySmall
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            directProviders.forEach { configured ->
                FilterChip(
                    selected = selectedDirectProviderIds.contains(configured.provider.providerId),
                    onClick = {
                        selectedDirectProviderIds = if (selectedDirectProviderIds.contains(configured.provider.providerId)) {
                            selectedDirectProviderIds - configured.provider.providerId
                        } else {
                            selectedDirectProviderIds + configured.provider.providerId
                        }
                    },
                    label = { Text(configured.displayName) },
                    enabled = !running
                )
            }
        }
        OutlinedButton(
            onClick = {
                val asked = prompt.trim()
                running = true
                error = null
                status = null
                scope.launch {
                    try {
                        val turns = runtime.runProviders(asked, selectedDirectProviderIds)
                        val succeeded = turns.count { it.result is ProviderResult.Success }
                        val failed = turns.size - succeeded
                        status = "$succeeded of ${turns.size} selected provider(s) responded; $failed failed."
                        if (succeeded > 0) prompt = ""
                        messages.clear()
                        messages.addAll(runtime.messages.loadMessages())
                        events.clear()
                        events.addAll(runtime.events().map { "${it.phase.name}: ${it.detail}" })
                        phase = runtime.convergence.currentPhase()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (err: Exception) {
                        error = err.message ?: "Direct provider request failed"
                        phase = ConvergencePhase.ERROR
                    } finally {
                        running = false
                    }
                }
            },
            enabled = prompt.isNotBlank() && selectedDirectProviderIds.isNotEmpty() && !running,
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (running) "Selected providers responding..." else "Ask selected provider(s) in parallel (optional fallback)") }

        Text("Owner decision", fontWeight = FontWeight.Bold)
        Text(
            "Accept, revise, or reject. The human owner retains final decision authority.",
            style = MaterialTheme.typography.bodySmall
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("Accept", "Revise", "Reject").forEach { choice ->
                OutlinedButton(
                    onClick = {
                        runtime.recordOwner(choice)
                        messages.clear()
                        messages.addAll(runtime.messages.loadMessages())
                    },
                    enabled = messages.isNotEmpty() && !running,
                    modifier = Modifier.weight(1f)
                ) { Text(choice) }
            }
        }
        OutlinedButton(
            onClick = {
                runtime.messages.clear()
                runtime.convergence.clear()
                messages.clear()
                events.clear()
                phase = ConvergencePhase.IDLE
                status = null
                error = null
                remoteRunning = false
                agentContributions = matchingGatewayConnections.map {
                    GatewayContribution(it.gatewayId, it.displayName, "ready", "")
                }
            },
            enabled = messages.isNotEmpty() && !running,
            modifier = Modifier.fillMaxWidth()
        ) { Text("Clear local conversation") }
        Text(
            "Alpha privacy boundary: only the current prompt is sent to each agent under its own project/task grant. Room history is stored locally in unencrypted app preferences; do not enter secrets. Shared hosted rooms live under Projects.",
            style = MaterialTheme.typography.labelSmall
        )
    }
}

/**
 * Visual collaboration hub: golden beams from each agent to a central
 * NEXUS hub, with information orbs that travel — and grow — along the beam
 * while an agent is working. The animation transition is composed ONLY
 * while a round is active; when idle the canvas is static, so the screen
 * does not recompose continuously while the user reads.
 */
@Composable
private fun AgentBeamVisualization(contributions: List<GatewayContribution>, active: Boolean) {
    if (active) {
        val transition = rememberInfiniteTransition(label = "nexus-beam")
        val travel by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1_200), repeatMode = RepeatMode.Restart),
            label = "information-sphere-travel"
        )
        BeamCanvas(contributions, travel, active = true)
    } else {
        BeamCanvas(contributions, travel = 0f, active = false)
    }
}

@Composable
private fun BeamCanvas(contributions: List<GatewayContribution>, travel: Float, active: Boolean) {
    val beam = Color(0xFFFFC857)
    val failed = MaterialTheme.colorScheme.error
    val muted = MaterialTheme.colorScheme.outline
    val visible = contributions.take(6)

    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().height(180.dp)) {
            Canvas(Modifier.fillMaxSize()) {
                val hub = Offset(size.width / 2f, size.height * 0.42f)
                visible.forEachIndexed { index, agent ->
                    val x = size.width * ((index + 1f) / (visible.size + 1f))
                    val start = Offset(x, size.height * 0.84f)
                    val color = when (agent.status) {
                        "ok", "working" -> beam
                        "error" -> failed
                        else -> muted
                    }
                    drawLine(
                        color = color.copy(alpha = if (agent.status == "ready" || agent.status == "skipped") 0.28f else 0.82f),
                        start = start,
                        end = hub,
                        strokeWidth = 3.dp.toPx(),
                        cap = StrokeCap.Round
                    )
                    if (active && agent.status == "working") {
                        // Growing information orb: it swells as it carries
                        // the agent's contribution toward the hub.
                        val progress = (travel + index * 0.19f) % 1f
                        val sphere = Offset(
                            start.x + (hub.x - start.x) * progress,
                            start.y + (hub.y - start.y) * progress
                        )
                        val coreRadius = (4.dp + 6.dp * progress).toPx()
                        drawCircle(beam.copy(alpha = 0.28f), radius = coreRadius * 2f, center = sphere)
                        drawCircle(Color(0xFFFFE7A3), radius = coreRadius, center = sphere)
                    }
                    drawCircle(color.copy(alpha = 0.2f), radius = 17.dp.toPx(), center = start)
                    drawCircle(color, radius = 10.dp.toPx(), center = start)
                }
                val pulse = if (active) travel * 7.dp.toPx() else 0f
                drawCircle(beam.copy(alpha = 0.14f), radius = 35.dp.toPx() + pulse, center = hub)
                drawCircle(beam.copy(alpha = 0.74f), radius = 22.dp.toPx() + pulse * 0.25f, center = hub)
                drawCircle(Color(0xFFFFF3D1), radius = 9.dp.toPx(), center = hub)
            }
            Text(
                "NEXUS",
                modifier = Modifier.align(Alignment.Center).offset(y = (-14).dp),
                color = Color(0xFF3B2B08),
                fontWeight = FontWeight.Bold
            )
        }
        if (visible.isEmpty()) {
            Text(
                "Connect and authorize personal agents to light the collaboration hub.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                visible.forEach { agent ->
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(agent.displayName, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                        Text(
                            agent.status.uppercase(),
                            style = MaterialTheme.typography.labelSmall,
                            color = when (agent.status) {
                                "ok", "working" -> MaterialTheme.colorScheme.primary
                                "error" -> MaterialTheme.colorScheme.error
                                else -> MaterialTheme.colorScheme.onSurfaceVariant
                            }
                        )
                    }
                }
            }
        }
    }
}

/**
 * Agents tab: the agent team, the personal-agent gateway, and the AI
 * identity designer — three sections of one scroll, because all three are
 * about *agents*. Formerly three separate top-level pages (Agents, Gateway,
 * Identity); nothing was removed, only grouped.
 */
@Composable
private fun AgentsScreen(runtime: RoomRuntime, identity: AgentIdentity, onIdentity: (AgentIdentity) -> Unit) = PageColumn(
    "Your agents",
    "Your team, their gateway connections, and the identity your AI shows the world."
) {
    var agents by remember { mutableStateOf(runtime.loadAgents()) }
    CascadeSection()
    HorizontalDivider()
    Text("Your agent team", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
    Text(
        "Only the on-device fake provider can run. Named cloud providers stay off until a key is saved and a live call is explicitly requested.",
        style = MaterialTheme.typography.bodySmall
    )
    agents.forEach { agent ->
        AgentRow(agent, canToggle = agent.kind == "fake") { enabled ->
            agents = runtime.setEnabled(agent.id, enabled)
        }
    }
    HorizontalDivider()
    GatewaySection()
    HorizontalDivider()
    IdentitySection(identity, onIdentity)
}

@Composable
private fun AgentRow(agent: AgentConfig, canToggle: Boolean, onEnabled: (Boolean) -> Unit) {
    Card(shape = RoundedCornerShape(20.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(agent.name, fontWeight = FontWeight.Bold)
                Text(
                    if (canToggle) "On-device fake \u00b7 ${agent.model}" else "Not connected \u00b7 ${agent.kind}",
                    style = MaterialTheme.typography.bodySmall
                )
            }
            Switch(checked = agent.enabled && canToggle, onCheckedChange = onEnabled, enabled = canToggle)
        }
    }
}

@Composable
private fun ColumnScope.GatewaySection() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { context.getSharedPreferences("core_nexus_gateway", Context.MODE_PRIVATE) }
    val gatewayStore = remember(context) { GatewayConnectionStore(context) }
    val initialConnections = remember(context) { gatewayStore.load() }
    var connections by remember(context) { mutableStateOf(initialConnections) }
    val initialOrigin = prefs.getString("origin", null) ?: initialConnections.firstOrNull()?.origin.orEmpty()
    var gatewayUrl by rememberSaveable { mutableStateOf(initialOrigin) }
    var connectionId by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.connectionId
            ?: prefs.getString("connectionId", "").orEmpty())
    }
    var agentName by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.displayName
            ?: prefs.getString("displayName", "").orEmpty())
    }
    var accessToken by remember(gatewayUrl) { mutableStateOf(SecretVault(context).get(gatewayTokenKey(gatewayUrl))) }
    var discovery by remember { mutableStateOf<GatewayDiscovery?>(null) }
    var pairingCode by remember { mutableStateOf("") }
    var ownerToken by remember { mutableStateOf("") }
    var projectId by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.projectId.orEmpty())
    }
    var purpose by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.purpose ?: "Participate in this project room")
    }
    var capability by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.capability.orEmpty())
    }
    var provider by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.provider.orEmpty())
    }
    var model by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.model.orEmpty())
    }
    var grantId by rememberSaveable {
        mutableStateOf(initialConnections.firstOrNull { it.origin == initialOrigin }?.grantId.orEmpty())
    }
    var prompt by rememberSaveable { mutableStateOf("") }
    var output by remember { mutableStateOf("") }
    var ownerOverviewText by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("Connect multiple independent agents. Remote gateways require HTTPS.") }
    var busy by remember { mutableStateOf(false) }

    fun selectConnection(item: SavedGatewayConnection) {
        gatewayUrl = item.origin
        accessToken = SecretVault(context).get(gatewayTokenKey(item.origin))
        connectionId = item.connectionId
        agentName = item.displayName
        projectId = item.projectId
        purpose = item.purpose
        grantId = item.grantId
        capability = item.capability
        provider = item.provider
        model = item.model
        discovery = null
        ownerToken = ""
        prefs.edit().putString("origin", item.origin).putString("connectionId", item.connectionId)
            .putString("displayName", item.displayName).putString("gatewayId", item.gatewayId).apply()
        status = "Selected ${item.displayName}. Its task grant is ${if (item.grantId.isBlank()) "not set" else "saved"}."
    }

    fun saveCurrentConnection(updatedGrantId: String = grantId) {
        val origin = GatewayClient.normalizeOrigin(gatewayUrl)
        val id = discovery?.gatewayId ?: connections.firstOrNull { it.origin == origin }?.gatewayId ?: origin
        val name = discovery?.displayName ?: agentName.ifBlank { "Personal Agent" }
        val item = SavedGatewayConnection(id, origin, connectionId, name, updatedGrantId, capability, provider, model, projectId, purpose)
        connections = gatewayStore.upsert(item)
        prefs.edit().putString("origin", origin).putString("connectionId", connectionId)
            .putString("displayName", name).putString("gatewayId", id).apply()
    }

    fun runGatewayAction(action: suspend () -> Unit) {
        scope.launch {
            busy = true
            try { action() }
            catch (error: Exception) { status = error.message ?: "Gateway request failed." }
            finally { busy = false }
        }
    }

    Text("Personal Agent Gateway", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
    Text(
        "Connect Kortana and independently developed assistants. Each agent keeps its own identity, credentials and private memory.",
        style = MaterialTheme.typography.bodyMedium
    )
    Panel(
        "Open compatibility",
        "Any personal agent can join through the published contract or a conformant adapter. Agents can identify by capabilities such as research, coding, translation or general assistance—no major-brand model is required."
    )

    if (connections.isNotEmpty()) {
        Text("Connected personal agents · ${connections.size}", fontWeight = FontWeight.Bold)
        connections.forEach { item ->
            OutlinedButton(
                onClick = { selectConnection(item) },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    (if (gatewayUrl == item.origin && connectionId == item.connectionId) "● " else "") +
                        item.displayName + " · " +
                        (if (item.grantId.isBlank()) "needs task grant" else "authorized")
                )
            }
        }
    }

    OutlinedTextField(
        value = gatewayUrl,
        onValueChange = {
            gatewayUrl = it
            connectionId = ""
            grantId = ""
            capability = ""
            provider = ""
            model = ""
            discovery = null
            ownerToken = ""
            accessToken = null
        },
        modifier = Modifier.fillMaxWidth(),
        label = { Text("Add / discover agent gateway URL") },
        placeholder = { Text("https://agent.example.com or http://127.0.0.1:8787") },
        singleLine = true,
        enabled = !busy
    )
    Button(
        onClick = { runGatewayAction {
            val found = GatewayClient.discover(gatewayUrl)
            discovery = found
            agentName = found.displayName
            if (found.agentCapabilities.isNotEmpty() && capability !in found.agentCapabilities) capability = found.agentCapabilities.first()
            if (provider.isBlank() && found.supportedProviders.isNotEmpty() && found.supportedProviders.first() != "*") provider = found.supportedProviders.first()
            status = "Discovered ${found.displayName} · contract ${found.contractVersion}"
        } },
        enabled = gatewayUrl.isNotBlank() && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Discover agent") }

    discovery?.let { found ->
        Panel(
            "Discovered: ${found.displayName}",
            "Gateway ID: ${found.gatewayId}\nProtocol: ${found.capabilities.joinToString().ifBlank { "Not declared" }}\nAgent skills: ${found.agentCapabilities.joinToString().ifBlank { "Owner-defined" }}\nProvider IDs: ${found.supportedProviders.joinToString().ifBlank { "Optional" }}\nModels: ${found.supportedModels.joinToString().ifBlank { "Optional" }}"
        )
    }

    OutlinedTextField(
        value = pairingCode,
        onValueChange = { pairingCode = it },
        modifier = Modifier.fillMaxWidth(),
        label = { Text("Owner-approved one-time pairing code") },
        visualTransformation = PasswordVisualTransformation(),
        singleLine = true,
        enabled = !busy
    )
    Button(
        onClick = { runGatewayAction {
            val origin = GatewayClient.normalizeOrigin(gatewayUrl)
            val paired = GatewayClient.pair(origin, pairingCode)
            SecretVault(context).put(gatewayTokenKey(origin), paired.accessToken)
            connectionId = paired.connectionId
            accessToken = paired.accessToken
            agentName = discovery?.displayName ?: agentName
            pairingCode = ""
            saveCurrentConnection("")
            status = "Paired ${agentName}. Connection token is encrypted on this device."
        } },
        enabled = discovery != null && pairingCode.isNotBlank() && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Pair and add this agent") }

    if (connectionId.isNotBlank()) {
        Panel(
            "Selected agent: ${agentName}",
            "Connection ID: ${connectionId}\nAccess token: encrypted with Android Keystore\nSaved agents: ${connections.size}"
        )
    }

    Text("Project and owner authorization", fontWeight = FontWeight.Bold)
    Text(
        "Use the agent owner's token to create a grant, or enter a grant ID that the agent owner has already approved. The owner token is sent only to this gateway and is never saved.",
        style = MaterialTheme.typography.bodySmall
    )
    OutlinedTextField(value = ownerToken, onValueChange = { ownerToken = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Optional gateway owner token") }, visualTransformation = PasswordVisualTransformation(),
        singleLine = true, enabled = !busy)
    OutlinedTextField(value = projectId, onValueChange = { projectId = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Shared project ID") }, singleLine = true, enabled = !busy)
    OutlinedTextField(value = purpose, onValueChange = { purpose = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Exact approved task purpose (same across agents)") }, enabled = !busy)
    OutlinedTextField(value = capability, onValueChange = { capability = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Agent capability (e.g. general-assistant, research, coding)") }, singleLine = true, enabled = !busy)
    OutlinedTextField(value = provider, onValueChange = { provider = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Optional provider identifier") }, singleLine = true, enabled = !busy)
    OutlinedTextField(value = model, onValueChange = { model = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Optional model / provider route identifier") }, singleLine = true, enabled = !busy)
    OutlinedTextField(value = grantId, onValueChange = { grantId = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text("Approved task grant ID") }, singleLine = true, enabled = !busy)
    Button(
        onClick = { runGatewayAction {
            val newGrant = GatewayClient.createGrant(gatewayUrl, ownerToken, connectionId, projectId, purpose, capability, provider, model)
            grantId = newGrant
            saveCurrentConnection(newGrant)
            status = "Created and saved a 24-hour grant for ${agentName}."
        } },
        enabled = ownerToken.length >= 32 && connectionId.isNotBlank() && projectId.isNotBlank() &&
            purpose.isNotBlank() && (capability.isNotBlank() || (provider.isNotBlank() && model.isNotBlank())) && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Create owner-approved task grant") }
    OutlinedButton(
        onClick = {
            if (connectionId.isNotBlank() && grantId.isNotBlank()) {
                saveCurrentConnection(grantId)
                status = "Saved the owner-issued task grant for ${agentName}."
            }
        },
        enabled = connectionId.isNotBlank() && grantId.isNotBlank() && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Save existing owner-issued grant") }

    HorizontalDivider()
    Text("Collaborate with your connected agents", fontWeight = FontWeight.Bold)
    OutlinedTextField(value = prompt, onValueChange = { prompt = it.take(4_000) },
        modifier = Modifier.fillMaxWidth(), label = { Text("Shared task for the selected agent or whole roster") },
        minLines = 3, enabled = !busy)
    Button(
        onClick = { runGatewayAction {
            val result = GatewayClient.invoke(gatewayUrl, accessToken.orEmpty(), grantId, projectId, purpose, capability, provider, model, prompt)
            output = "${agentName}\n${result.output}"
            status = "Response received from ${agentName} · ${result.invocationId}"
        } },
        enabled = accessToken != null && grantId.isNotBlank() && projectId.isNotBlank() &&
            purpose.isNotBlank() && (capability.isNotBlank() || (provider.isNotBlank() && model.isNotBlank())) && prompt.isNotBlank() && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Send to selected agent") }

    Button(
        onClick = { runGatewayAction {
            require(projectId.isNotBlank() && purpose.isNotBlank() && prompt.isNotBlank()) {
                "Project, exact purpose, and task input are required."
            }
            val results = GatewayRosterInvoker(context).invokeAll(prompt, projectId, purpose)
            require(results.isNotEmpty()) { "No agents have a saved task grant for this project and purpose." }
            output = results.joinToString("\n\n") { "${it.displayName} · ${it.status}\n${it.output}" }
            val completed = results.count { it.status == "ok" }
            val skipped = results.count { it.status == "skipped" }
            val failed = results.count { it.status == "error" }
            status = "Parallel agent round: $completed succeeded, $failed failed, $skipped skipped."
        } },
        enabled = connections.any { it.grantId.isNotBlank() && it.projectId == projectId && it.purpose == purpose } &&
            projectId.isNotBlank() && purpose.isNotBlank() && prompt.isNotBlank() && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text(if (busy) "Agents responding..." else "Ask all authorized agents in parallel") }

    if (output.isNotBlank()) Panel("Agent contributions", output)

    if (connectionId.isNotBlank() && grantId.isNotBlank()) {
        OutlinedButton(
            onClick = { runGatewayAction {
                GatewayClient.revokeGrant(gatewayUrl, ownerToken, grantId)
                grantId = ""
                saveCurrentConnection("")
                status = "Task grant revoked at the agent gateway and cleared from this device."
            } },
            enabled = ownerToken.length >= 32 && !busy,
            modifier = Modifier.fillMaxWidth()
        ) { Text("Revoke selected task grant") }
    }

    OutlinedButton(
        onClick = { runGatewayAction {
            ownerOverviewText = GatewayClient.ownerOverview(gatewayUrl, ownerToken).toString(2)
            status = "Loaded owner-only connection, grant and audit overview. No secrets or prompt bodies are included."
        } },
        enabled = ownerToken.length >= 32 && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Review owner grants and audit history") }
    if (ownerOverviewText.isNotBlank()) Panel("Owner-only gateway overview", ownerOverviewText)

    OutlinedButton(
        onClick = { runGatewayAction {
            val origin = GatewayClient.normalizeOrigin(gatewayUrl)
            if (ownerToken.length >= 32 && connectionId.isNotBlank()) GatewayClient.revokeConnection(origin, ownerToken, connectionId)
            SecretVault(context).remove(gatewayTokenKey(origin))
            connections = gatewayStore.remove(origin)
            val next = connections.firstOrNull()
            gatewayUrl = next?.origin.orEmpty()
            accessToken = next?.let { SecretVault(context).get(gatewayTokenKey(it.origin)) }
            connectionId = next?.connectionId.orEmpty()
            agentName = next?.displayName.orEmpty()
            grantId = next?.grantId.orEmpty()
            capability = next?.capability.orEmpty()
            provider = next?.provider.orEmpty()
            model = next?.model.orEmpty()
            val edit = prefs.edit().remove("connectionId").remove("displayName").remove("gatewayId")
            if (next == null) edit.remove("origin") else edit.putString("origin", next.origin)
            edit.apply()
            status = if (ownerToken.length >= 32) "Remote connection revoked and removed from this device." else "Local connection removed. Ask the agent owner to revoke it remotely."
            ownerToken = ""
        } },
        enabled = accessToken != null && !busy,
        modifier = Modifier.fillMaxWidth()
    ) { Text("Disconnect selected agent") }

    Text(status, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
    Panel(
        "Privacy and collaboration boundary",
        "Each agent receives only the task input under its own owner-approved grant. Provider keys and private memories remain with their owners. This alpha can call the saved roster in parallel from one device; hosted multi-user rooms and remote participant synchronization are still separate work."
    )
}

@Composable
private fun ColumnScope.IdentitySection(identity: AgentIdentity, onIdentity: (AgentIdentity) -> Unit) {
    Text("Your AI, its own identity", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
    Text(
        "Choose a starting form, create something original, or invite your assistant to design the way it wants to be represented. Identity settings are free and saved on this device.",
        style = MaterialTheme.typography.bodyMedium
    )
    val paletteColors = identity.palette.colors.map { Color(it) }
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Column(Modifier.fillMaxWidth().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(116.dp).background(Brush.linearGradient(paletteColors), RoundedCornerShape(if (identity.form == IdentityForm.GEOMETRIC) 24.dp else 58.dp)), contentAlignment = Alignment.Center) {
                Text(identity.symbol, style = MaterialTheme.typography.displayLarge, color = Color.White)
            }
            Text(identity.name.ifBlank { "My AI" }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text("${identity.form.label} · ${identity.palette.label}", style = MaterialTheme.typography.bodySmall)
        }
    }
    OutlinedTextField(value = identity.name, onValueChange = { onIdentity(identity.copy(name = it.take(40))) }, label = { Text("Assistant name") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
    Text("Choose a form", fontWeight = FontWeight.Bold)
    IdentityForm.entries.chunked(2).forEach { pair ->
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            pair.forEach { form ->
                FilterChip(selected = identity.form == form, onClick = { onIdentity(identity.copy(form = form, symbol = if (form == IdentityForm.CUSTOM) "✧" else form.symbol)) }, label = { Text("${form.symbol} ${form.label}") }, modifier = Modifier.weight(1f))
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
    Text("Color language", fontWeight = FontWeight.Bold)
    IdentityPalette.entries.forEach { palette ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            RadioButton(selected = identity.palette == palette, onClick = { onIdentity(identity.copy(palette = palette)) })
            Text(palette.label)
            Spacer(Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { palette.colors.forEach { color -> Box(Modifier.size(18.dp).background(Color(color), RoundedCornerShape(9.dp))) } }
        }
    }
    Text("Signature mark", fontWeight = FontWeight.Bold)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        listOf("✦", "◈", "◎", "☯", "⚡", "❋", "🐉", "🦊", "⬡").forEach { mark ->
            FilterChip(selected = identity.symbol == mark, onClick = { onIdentity(identity.copy(symbol = mark)) }, label = { Text(mark) })
        }
    }
    Text("Who designs the identity?", fontWeight = FontWeight.Bold)
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = identity.designer == IdentityDesigner.OWNER, onClick = { onIdentity(identity.copy(designer = IdentityDesigner.OWNER, assistantProposalPending = false)) })
        Column(Modifier.weight(1f)) { Text("I'll design it"); Text("Full creative control stays with you.", style = MaterialTheme.typography.bodySmall) }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = identity.designer == IdentityDesigner.ASSISTANT, onClick = { onIdentity(identity.copy(designer = IdentityDesigner.ASSISTANT)) })
        Column(Modifier.weight(1f)) { Text("Let my assistant design itself"); Text("It can propose a look when connected assistant invocation is available.", style = MaterialTheme.typography.bodySmall) }
    }
    OutlinedTextField(value = identity.designBrief, onValueChange = { onIdentity(identity.copy(designBrief = it.take(600))) }, modifier = Modifier.fillMaxWidth(), label = { Text("Creative brief (optional)") }, placeholder = { Text("An ancient forest intelligence made of living light and floating leaves…") }, minLines = 3)
    if (identity.designer == IdentityDesigner.ASSISTANT) {
        Button(onClick = { onIdentity(identity.copy(assistantProposalPending = true)) }, modifier = Modifier.fillMaxWidth()) { Text("Save self-design request") }
        if (identity.assistantProposalPending) {
            Text("Your request is saved. A connected assistant can create and return a proposal once live gateway/provider invocation is enabled; no design has been generated yet.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        }
    }
    Panel("Open-ended by design", "These presets are starting points, not limits. The identity format is designed to grow into layered materials, animation, custom geometry, uploaded artwork, and original agent-created designs. No paid kits or marketplace restrictions at launch.")
}

@Composable
private fun SettingsScreen(preference: ThemePreference, onPreference: (ThemePreference) -> Unit, onOpen: (NexusDestination) -> Unit) = PageColumn(
    "Appearance and control",
    "Choose a visual identity. Provider keys saved here are encrypted on this device; direct providers are an optional fallback — personal gateways remain the preferred path."
) {
    Text("Theme", fontWeight = FontWeight.Bold)
    listOf(
        ThemePreference.SYSTEM to "System default — follows your device",
        ThemePreference.LIGHT to "Light — Blue Marble",
        ThemePreference.DARK to "Dark — Black & Red Marble"
    ).forEach { (choice, label) ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            RadioButton(selected = preference == choice, onClick = { onPreference(choice) })
            Text(label)
        }
    }
    Button(onClick = { onOpen(NexusDestination.AGENTS) }, modifier = Modifier.fillMaxWidth()) { Text("Your agents and gateway") }
    OutlinedButton(onClick = { onOpen(NexusDestination.PROJECTS) }, modifier = Modifier.fillMaxWidth()) { Text("Hosted projects") }
    Panel("Privacy first", "Project-scoped permissions, revocation, attribution, and audit history are core requirements.")
    KeyVaultPanel()
    Panel("Release status", "6.0.0-alpha.7 development line. Local multi-agent panel is simulated; compatible personal gateways can be invoked with owner-approved grants; hosted collaboration and cross-device tasks are implemented. Optional direct fallback is live for OpenAI, Anthropic, and Gemini. Live peer critique and coordinator synthesis across real provider outputs, production backend configuration, and voice/video transport remain follow-on work.")
}
