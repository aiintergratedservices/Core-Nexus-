package com.corenexus.mobile

import android.os.Bundle
import android.content.Context
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.data.LocalRoomStore
import com.corenexus.mobile.model.NexusTheme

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
    HOME("Home"), ROOM("Collective"), AGENTS("Agents"), GATEWAY("Gateway"), VOICE("Voice"), SETTINGS("Settings")
}

private const val UI_PREFS = "core_nexus_ui"
private const val KEY_THEME = "theme_v1"

private fun loadTheme(context: Context): NexusTheme {
    val saved = context.getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).getString(KEY_THEME, null)
    return NexusTheme.values().firstOrNull { it.name == saved } ?: NexusTheme.BLUE_MARBLE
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
    // rememberSaveable keeps consent switches across rotation; they reset on app restart by design.
    var transcription by rememberSaveable { mutableStateOf(false) }
    var translation by rememberSaveable { mutableStateOf(false) }
    var synthesis by rememberSaveable { mutableStateOf(false) }
    var dubbing by rememberSaveable { mutableStateOf(false) }
    val dark = theme.isDark
    val scheme = themeColors(theme)
    MaterialTheme(colorScheme = scheme) {
        Scaffold(
            bottomBar = {
                NavigationBar {
                    listOf(Page.HOME, Page.ROOM, Page.AGENTS, Page.GATEWAY, Page.VOICE, Page.SETTINGS).forEach { item ->
                        NavigationBarItem(
                            selected = page == item,
                            onClick = { page = item },
                            icon = { Icon(when(item) {
                                Page.HOME -> Icons.Default.Home
                                Page.ROOM -> Icons.Default.Groups
                                Page.AGENTS -> Icons.Default.Psychology
                                Page.GATEWAY -> Icons.Default.Hub
                                Page.VOICE -> Icons.Default.Translate
                                Page.SETTINGS -> Icons.Default.Settings
                            }, contentDescription = item.label) },
                            label = { Text(item.label) }
                        )
                    }
                }
            }
        ) { padding ->
            Box(Modifier.fillMaxSize().background(
                Brush.verticalGradient(listOf(scheme.background, if (dark) scheme.surface else Color(0xFFD3E8FF)))
            ).padding(padding)) {
                when (page) {
                    Page.HOME -> HomeScreen(onOpen = { page = it })
                    Page.ROOM -> CollectiveScreen()
                    Page.AGENTS -> AgentsScreen()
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
                    })
                }
            }
        }
    }
}

@Composable
private fun PageColumn(title: String, subtitle: String, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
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
    "Bring people, personal agents, and AI providers into one human-owned workspace."
) {
    Box(Modifier.fillMaxWidth().height(150.dp).background(
        Brush.radialGradient(listOf(Color(0xFF79C8FF), Deep, Color(0xFF07182C)), radius = 550f),
        RoundedCornerShape(26.dp)
    ), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Default.AllInclusive, null, tint = Gold, modifier = Modifier.size(58.dp))
            Text("CONVERGENCE", color = Color.White, fontWeight = FontWeight.Bold)
            Text("Contributions converge here", color = Color.White.copy(alpha = .8f))
        }
    }
    Panel("Nexus Collective", "Create shared rooms and invite people or explicitly delegated personal agents.")
    Panel("Universal Agent Gateway", "Connect compatible assistants without exporting their provider credentials.")
    Button(onClick = { onOpen(Page.ROOM) }, modifier = Modifier.fillMaxWidth()) { Text("Open collaboration room") }
    OutlinedButton(onClick = { onOpen(Page.GATEWAY) }, modifier = Modifier.fillMaxWidth()) { Text("Connect a personal agent") }
}

@Composable
private fun CollectiveScreen() {
    val context = LocalContext.current
    val store = remember(context) { LocalRoomStore(context) }
    val messages = remember(store) { mutableStateListOf<String>().apply { addAll(store.loadMessages()) } }
    var prompt by remember { mutableStateOf("") }

    PageColumn(
        "Shared project room",
        "Every contribution keeps its author identity. Private memories are never shared by default."
    ) {
        Panel("Project space", "Room membership, task scope, and human ownership are designed to be explicit.")
        Panel("Convergence activity", "Golden links and information spheres will reflect real queued, responding, critique, and synthesis events when orchestration is connected.")
        Panel("Owner decision", "The coordinator can summarize proposals, but unresolved disagreements remain visible.")

        Text("On-device conversation", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        if (messages.isEmpty()) {
            Text("No local messages yet. Your first message will be saved on this device.", style = MaterialTheme.typography.bodyMedium)
        } else {
            messages.forEachIndexed { index, message ->
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("You · Local message ${index + 1}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        Text(message)
                    }
                }
            }
        }
        OutlinedTextField(
            value = prompt,
            onValueChange = { prompt = it.take(4000) },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Message the room") },
            minLines = 2
        )
        Button(
            onClick = {
                val saved = store.appendMessage(prompt)
                messages.clear()
                messages.addAll(saved)
                prompt = ""
            },
            enabled = prompt.isNotBlank(),
            modifier = Modifier.fillMaxWidth()
        ) { Text("Save message on this device") }
        OutlinedButton(
            onClick = { store.clear(); messages.clear() },
            enabled = messages.isNotEmpty(),
            modifier = Modifier.fillMaxWidth()
        ) { Text("Clear local conversation") }
        Text(
            "Local-only alpha: stored on this device, not sent to others, and not encrypted. Do not enter secrets or sensitive information.",
            style = MaterialTheme.typography.labelSmall
        )
    }
}

@Composable
private fun AgentsScreen() = PageColumn(
    "Your agent team",
    "Select and configure providers. Availability is not implied by the presence of a provider name."
) {
    listOf("OpenAI", "Anthropic Claude", "Google Gemini", "xAI Grok", "DeepSeek", "Mistral", "Ollama / local", "Custom OpenAI-compatible").forEach {
        Panel(it, "Provider adapter connection and credential validation are pending integration.")
    }
}

@Composable
private fun GatewayScreen() = PageColumn(
    "Personal Agent Gateway",
    "Use an assistant's existing provider connections through a secure, owner-approved bridge."
) {
    Panel("Pair a compatible assistant", "Capability discovery, one-time owner pairing, short-lived scoped tokens, replay protection, and revocation are required.")
    Panel("Your provider secrets stay there", "Core Nexus must never read or copy API keys from your assistant's environment.")
    Panel("Compatibility", "Only assistants implementing the published Gateway contract and passing conformance tests can connect.")
    Text("Gateway contract: docs/GATEWAY-CONTRACT.md", style = MaterialTheme.typography.labelMedium)
}

@Composable
private fun VoiceScreen(
    transcription: Boolean, onTranscription: (Boolean) -> Unit,
    translation: Boolean, onTranslation: (Boolean) -> Unit,
    synthesis: Boolean, onSynthesis: (Boolean) -> Unit,
    dubbing: Boolean, onDubbing: (Boolean) -> Unit
) = PageColumn(
    "Universal voice & video",
    "Each person speaks naturally; each listener chooses their language and audio/caption preference."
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
private fun SettingsScreen(theme: NexusTheme, onTheme: (NexusTheme) -> Unit) = PageColumn(
    "Appearance & control",
    "Choose a visual identity. Production accessibility and persistence checks remain release gates."
) {
    NexusTheme.values().forEach { choice ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            RadioButton(selected = theme == choice, onClick = { onTheme(choice) })
            Text(choice.label)
        }
    }
    Panel("Privacy first", "Project-scoped permissions, revocation, attribution, and audit history are core requirements.")
    Panel("Release status", "6.0 development build. External gateways, remote collaboration, and live voice/video are not yet enabled.")
}
