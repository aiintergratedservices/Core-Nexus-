package com.corenexus.mobile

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
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.model.AgentConfig
import com.corenexus.mobile.model.AgentIdentity
import com.corenexus.mobile.model.IdentityDesigner
import com.corenexus.mobile.model.IdentityForm
import com.corenexus.mobile.model.IdentityPalette
import com.corenexus.mobile.model.ConvergencePhase
import com.corenexus.mobile.model.NexusTheme
import com.corenexus.mobile.ui.KeyVaultPanel
import com.corenexus.mobile.ui.RoomRuntime
import kotlinx.coroutines.launch

private val Ice = Color(0xFFEAF4FF)
private val Deep = Color(0xFF102B49)
private val Gold = Color(0xFFFFD36A)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { NexusApp() }
    }
}

private enum class Page(val label: String) {
    HOME("Home"), ROOM("Collective"), AGENTS("Agents"), IDENTITY("AI Identity"), GATEWAY("Gateway"), VOICE("Voice"), SETTINGS("Settings")
}

private const val UI_PREFS = "core_nexus_ui"
private const val KEY_THEME = "theme_v1"

private fun loadTheme(context: Context): NexusTheme {
    val saved = context.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).getString(KEY_THEME, null)
    return NexusTheme.entries.firstOrNull { it.name == saved } ?: NexusTheme.BLUE_MARBLE
}

private fun saveTheme(context: Context, theme: NexusTheme) {
    context.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).edit().putString(KEY_THEME, theme.name).apply()
}

private fun themeColors(theme: NexusTheme): ColorScheme = when (theme) {
    NexusTheme.BLUE_MARBLE -> lightColorScheme(primary = Color(0xFF1766A5), background = Ice, surface = Color.White)
    NexusTheme.LIGHT -> lightColorScheme(primary = Color(0xFF374151), background = Color(0xFFF7F7F8), surface = Color.White)
    NexusTheme.RED_MARBLE -> darkColorScheme(primary = Color(0xFFFF6666), background = Color(0xFF160E14), surface = Color(0xFF251820))
    NexusTheme.MIDNIGHT -> darkColorScheme(primary = Color(0xFF8AB4FF), background = Color(0xFF0B0F1A), surface = Color(0xFF162036))
    NexusTheme.FOREST -> darkColorScheme(primary = Color(0xFF7BD389), background = Color(0xFF0E1A12), surface = Color(0xFF17291D))
    NexusTheme.PURPLE_DREAM -> darkColorScheme(primary = Color(0xFFC39BFF), background = Color(0xFF150F22), surface = Color(0xFF221833))
}

@Composable
private fun NexusApp() {
    val context = LocalContext.current
    var page by remember { mutableStateOf(Page.HOME) }
    var theme by remember { mutableStateOf(loadTheme(context)) }
    var identity by remember { mutableStateOf(AgentIdentity.load(context)) }
    var transcription by rememberSaveable { mutableStateOf(false) }
    var translation by rememberSaveable { mutableStateOf(false) }
    var synthesis by rememberSaveable { mutableStateOf(false) }
    var dubbing by rememberSaveable { mutableStateOf(false) }
    val runtime = remember(context) { RoomRuntime(context) }
    val dark = theme.isDark
    val scheme = themeColors(theme)
    MaterialTheme(colorScheme = scheme) {
        Scaffold(
            bottomBar = {
                NavigationBar {
                    listOf(Page.HOME, Page.ROOM, Page.AGENTS, Page.IDENTITY, Page.SETTINGS).forEach { item ->
                        NavigationBarItem(
                            selected = page == item,
                            onClick = { page = item },
                            icon = {
                                Icon(
                                    when (item) {
                                        Page.HOME -> Icons.Default.Home
                                        Page.ROOM -> Icons.Default.Groups
                                        Page.AGENTS -> Icons.Default.Psychology
                                        Page.IDENTITY -> Icons.Default.Face
                                        Page.GATEWAY -> Icons.Default.Hub
                                        Page.VOICE -> Icons.Default.Translate
                                        Page.SETTINGS -> Icons.Default.Settings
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
            Box(
                Modifier.fillMaxSize().background(
                    Brush.verticalGradient(listOf(scheme.background, if (dark) scheme.surface else Color(0xFFD3E8FF)))
                ).padding(padding)
            ) {
                when (page) {
                    Page.HOME -> HomeScreen(onOpen = { page = it })
                    Page.ROOM -> CollectiveScreen(runtime)
                    Page.AGENTS -> AgentsScreen(runtime)
                    Page.IDENTITY -> IdentityScreen(identity) { next -> identity = next; AgentIdentity.save(context, next) }
                    Page.GATEWAY -> GatewayScreen()
                    Page.VOICE -> VoiceScreen(
                        transcription, { transcription = it },
                        translation, { translation = it },
                        synthesis, { synthesis = it },
                        dubbing, { dubbing = it }
                    )
                    Page.SETTINGS -> SettingsScreen(theme = theme, onTheme = {
                        theme = it
                        saveTheme(context, it)
                    }, onOpen = { page = it })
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
private fun HomeScreen(onOpen: (Page) -> Unit) = PageColumn(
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
    Panel("What you can do now", "Run a local multi-agent panel offline, then record Accept, Revise, or Reject. Themes persist. Voice switches are consent UI only.")
    Panel("What is not live yet", "Remote rooms, gateway pairing, and microphone or camera transport are not connected.")
    Button(onClick = { onOpen(Page.ROOM) }, modifier = Modifier.fillMaxWidth()) { Text("Open collaboration room") }
    Button(onClick = { onOpen(Page.IDENTITY) }, modifier = Modifier.fillMaxWidth()) { Text("Design your AI identity") }
    OutlinedButton(onClick = { onOpen(Page.SETTINGS) }, modifier = Modifier.fillMaxWidth()) { Text("Theme and provider key") }
}

@Composable
private fun CollectiveScreen(runtime: RoomRuntime) {
    val scope = rememberCoroutineScope()
    val messages = remember { mutableStateListOf<String>().apply { addAll(runtime.messages.loadMessages()) } }
    val events = remember { mutableStateListOf<String>() }
    var prompt by remember { mutableStateOf("") }
    var critique by rememberSaveable { mutableStateOf(false) }
    var running by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var phase by remember { mutableStateOf(ConvergencePhase.IDLE) }

    PageColumn(
        "Shared project room",
        "This panel runs on the device with the fake provider. Replies are labeled. Nothing is uploaded."
    ) {
        Panel("Convergence", "Phase: ${phase.name}. Events appear only when a panel actually runs.")
        if (events.isEmpty()) {
            Text("No orchestration events yet.", style = MaterialTheme.typography.bodyMedium)
        } else {
            events.takeLast(8).forEach { line -> Text(line, style = MaterialTheme.typography.bodySmall) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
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
            Text("Include critique", modifier = Modifier.weight(1f))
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
        ) { Text(if (running) "Running panel..." else "Run local panel") }
        Text("Owner decision", fontWeight = FontWeight.Bold)
        Text(
            "Accept, revise, or reject. This stays on the phone. It does not call a model or change a server.",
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
            },
            enabled = messages.isNotEmpty() && !running,
            modifier = Modifier.fillMaxWidth()
        ) { Text("Clear local conversation") }
        Text(
            "Local-only alpha: stored on this device, not encrypted, not shared. Do not enter secrets.",
            style = MaterialTheme.typography.labelSmall
        )
    }
}

@Composable
private fun AgentsScreen(runtime: RoomRuntime) {
    var agents by remember { mutableStateOf(runtime.loadAgents()) }
    PageColumn(
        "Your agent team",
        "Only the on-device fake provider can run. Named cloud providers stay off until a key is saved and a live call is explicitly requested."
    ) {
        agents.forEach { agent ->
            AgentRow(agent, canToggle = agent.kind == "fake") { enabled ->
                agents = runtime.setEnabled(agent.id, enabled)
            }
        }
    }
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
private fun GatewayScreen() {
    val context = LocalContext.current
    val client = remember(context) { com.corenexus.mobile.data.PersonalAgentGatewayClient(context) }
    val scope = rememberCoroutineScope()
    var gatewayUrl by rememberSaveable { mutableStateOf("") }
    var pairingCode by rememberSaveable { mutableStateOf("") }
    var discovery by remember { mutableStateOf<com.corenexus.mobile.data.GatewayDiscovery?>(null) }
    var connection by remember { mutableStateOf(client.connectionSummary().orEmpty()) }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    PageColumn(
        "Personal Agent Gateway",
        "Connect Kortana or any compatible personal assistant. Provider secrets stay inside that assistant."
    ) {
        OutlinedTextField(
            value = gatewayUrl, onValueChange = { gatewayUrl = it.take(300) },
            modifier = Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Gateway URL (HTTPS required remotely)") },
            placeholder = { Text("https://my-agent.example") }
        )
        Button(
            onClick = {
                busy = true
                status = "Discovering capabilities…"
                scope.launch {
                    val result = runCatching {
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { client.discover(gatewayUrl) }
                    }
                    result.onSuccess { discovery = it; status = "Compatible contract discovered." }
                        .onFailure { status = it.message ?: "Discovery failed." }
                    busy = false
                }
            },
            enabled = gatewayUrl.isNotBlank() && !busy,
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (busy) "Connecting…" else "Discover assistant") }

        discovery?.let { agent ->
            Panel(agent.displayName, "Gateway ID: ${agent.gatewayId}\nContract: ${agent.contractVersion}\nCapabilities: ${agent.capabilities.joinToString().ifBlank { "none advertised" }}\nProviders: ${agent.supportedProviders.joinToString().ifBlank { "not listed" }}")
            OutlinedTextField(
                value = pairingCode, onValueChange = { pairingCode = it.take(128) },
                modifier = Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("Owner-approved one-time pairing code") }
            )
            Button(
                onClick = {
                    busy = true
                    status = "Exchanging owner-approved pairing code…"
                    scope.launch {
                        val result = runCatching {
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { client.pair(gatewayUrl, pairingCode) }
                        }
                        result.onSuccess {
                            connection = "Paired · connection ${it.connectionId} · expires ${it.expiresAt}"
                            pairingCode = ""
                            status = "Paired. The access token is encrypted in Android Keystore."
                        }.onFailure { status = it.message ?: "Pairing failed." }
                        busy = false
                    }
                },
                enabled = pairingCode.isNotBlank() && !busy,
                modifier = Modifier.fillMaxWidth()
            ) { Text("Pair this device") }
        }

        if (connection.isNotBlank()) {
            Panel("Connected assistant", connection)
            OutlinedButton(onClick = {
                client.disconnectLocally()
                connection = ""
                status = "Local token removed. Revoke the connection at the gateway owner as well."
            }, modifier = Modifier.fillMaxWidth()) { Text("Disconnect this device") }
        }
        if (status.isNotBlank()) Text(status, color = MaterialTheme.colorScheme.primary)
        Panel("Permission boundary", "Pairing alone does not authorize model calls. Each project task still requires a separate owner-created grant. Nexus never receives provider API keys or unrestricted private memory.")
        Panel("Independent builders welcome", "Any self-hosted, open-source, experimental, or custom assistant can implement the published contract. Brand names are not an allowlist.")
        Text("Gateway contract: docs/GATEWAY-CONTRACT.md", style = MaterialTheme.typography.labelMedium)
        Text("Alpha limitation: this screen discovers and pairs. Project grant creation and live agent invocation are the next integration step.", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun VoiceScreen(
    transcription: Boolean, onTranscription: (Boolean) -> Unit,
    translation: Boolean, onTranslation: (Boolean) -> Unit,
    synthesis: Boolean, onSynthesis: (Boolean) -> Unit,
    dubbing: Boolean, onDubbing: (Boolean) -> Unit
) = PageColumn(
    "Universal voice and video",
    "Each person speaks naturally; each listener chooses their language and audio or caption preference."
) {
    Panel("Session consent", "These switches are local UI state only. No microphone or camera is activated in this alpha.")
    ConsentRow("Transcription", transcription, onTranscription)
    ConsentRow("Translation", translation, onTranslation)
    ConsentRow("Speech synthesis", synthesis, onSynthesis)
    ConsentRow("Voice-preserving dubbing (explicit opt-in)", dubbing, onDubbing)
    if (dubbing && !synthesis) Text("Voice-preserving dubbing also requires speech-synthesis consent.", color = MaterialTheme.colorScheme.error)
    Panel("Per-listener routing", "Translated audio, captions, original audio, speaker attribution, and uncertainty indicators are specified; live media transport is not connected.")
}

@Composable
private fun ConsentRow(label: String, checked: Boolean, onChecked: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked, onCheckedChange = onChecked)
    }
}


@Composable
private fun IdentityScreen(identity: AgentIdentity, onIdentity: (AgentIdentity) -> Unit) = PageColumn(
    "Your AI, its own identity",
    "Choose a starting form, create something original, or invite your assistant to design the way it wants to be represented. Identity settings are free and saved on this device."
) {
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
private fun SettingsScreen(theme: NexusTheme, onTheme: (NexusTheme) -> Unit, onOpen: (Page) -> Unit) = PageColumn(
    "Appearance and control",
    "Choose a visual identity. A saved provider key stays on this device and is not used by the offline panel."
) {
    NexusTheme.entries.forEach { choice ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            RadioButton(selected = theme == choice, onClick = { onTheme(choice) })
            Text(choice.label)
        }
    }
    Button(onClick = { onOpen(Page.GATEWAY) }, modifier = Modifier.fillMaxWidth()) { Text("Personal Agent Gateway") }
    OutlinedButton(onClick = { onOpen(Page.VOICE) }, modifier = Modifier.fillMaxWidth()) { Text("Voice and translation settings") }
    Panel("Privacy first", "Project-scoped permissions, revocation, attribution, and audit history are core requirements.")
    KeyVaultPanel()
    Panel("Release status", "6.0 alpha, versionCode 62. The on-device panel works. Gateways, remote rooms, and live voice are not enabled.")
}
