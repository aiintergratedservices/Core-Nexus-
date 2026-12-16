package com.corenexus.mobile.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.speech.RecognizerIntent
import android.speech.tts.TextToSpeech
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.corenexus.mobile.orchestration.BudgetMode
import com.corenexus.mobile.orchestration.Cascade
import com.corenexus.mobile.orchestration.CascadeLane
import java.util.Locale

/**
 * Personal Cascade section (Agents tab). Lane cards with used/remaining/reset/
 * cost/health, budget modes, 80% soft-stop, savings estimate, accessibility
 * pack basics (voice in/out, read-aloud sentence highlight, dyslexia spacing,
 * plain language), data-saver text-first, EN/ES copy. State is
 * rememberSaveable + SharedPreferences so rotation never loses the page.
 * Honest labels only: consumer apps are manual bridges, never auto-routed.
 */
private data class Copy(
    val title: String, val subtitle: String, val saved: String, val estimate: String,
    val budget: String, val lanes: String, val used: String, val remaining: String,
    val unknownLimit: String, val resetUnknown: String, val softStop: String,
    val logUse: String, val ask: String, val speak: String, val readAloud: String,
    val accessibility: String, val dyslexia: String, val plain: String,
    val dataSaver: String, val voiceOut: String, val nextLane: String,
    val manualNote: String, val summary: String
)

private val EN = Copy(
    "Personal Cascade", "Your agents, one team. Free lanes first, honest labels always.",
    "Estimated saved vs subscriptions", "Estimate only — based on tasks done here.",
    "Budget mode", "Your lanes", "used today", "left today",
    "limit not set — add your provider limit to track what's left",
    "reset time not set", "Past 80% — soft-stop on. Cascade will route around it.",
    "Log one use", "Ask your cascade", "Speak", "Read aloud",
    "Accessibility", "Dyslexia-friendly spacing", "Plain language",
    "Data saver (text first)", "Voice replies", "Next task goes to",
    "Manual bridge: you send it in that app yourself and paste the answer back. Core Nexus never drives consumer apps or uses their quota.",
    "Cascade routes each task to the best lane you lawfully control. Free lanes are used first in Free-only and Smart modes. When a lane passes 80 percent of its daily limit, Cascade routes around it. Answers can be checked by a second lane, with citations and a confidence score."
)
private val ES = Copy(
    "Cascada personal", "Tus agentes, un equipo. Carriles gratis primero, etiquetas honestas siempre.",
    "Ahorro estimado frente a suscripciones", "Solo una estimación — según las tareas hechas aquí.",
    "Modo de presupuesto", "Tus carriles", "usado hoy", "queda hoy",
    "límite no puesto — agrega el límite de tu proveedor para ver lo que queda",
    "hora de reinicio no puesta", "Más del 80% — pausa suave activada. La cascada buscará otro carril.",
    "Registrar un uso", "Pregunta a tu cascada", "Hablar", "Leer en voz alta",
    "Accesibilidad", "Espaciado amable para dislexia", "Lenguaje simple",
    "Ahorro de datos (texto primero)", "Respuestas por voz", "La próxima tarea va a",
    "Puente manual: tú lo envías en esa app y pegas la respuesta aquí. Core Nexus nunca maneja apps de consumo ni usa su cuota.",
    "La cascada envía cada tarea al mejor carril que controlas legalmente. Los carriles gratis se usan primero. Cuando un carril pasa el 80 por ciento de su límite diario, la cascada busca otro. Un segundo carril puede revisar las respuestas, con citas y un nivel de confianza."
)

@Composable
fun CascadeSection() {
    val context = LocalContext.current
    val prefs = remember(context) {
        context.getSharedPreferences("core_nexus_cascade", Context.MODE_PRIVATE)
    }
    var spanish by rememberSaveable { mutableStateOf(prefs.getBoolean("spanish", false)) }
    val copy = if (spanish) ES else EN
    var modeName by rememberSaveable {
        mutableStateOf(prefs.getString("mode", BudgetMode.FREE_ONLY.name) ?: BudgetMode.FREE_ONLY.name)
    }
    val mode = runCatching { BudgetMode.valueOf(modeName) }.getOrDefault(BudgetMode.FREE_ONLY)
    var usedCounts by remember {
        mutableStateOf(Cascade.defaultLanes().associate {
            it.id to prefs.getInt("used_${it.id}", 0)
        })
    }
    var tasksDone by rememberSaveable { mutableStateOf(prefs.getInt("tasks_done", 0)) }
    var dyslexia by rememberSaveable { mutableStateOf(prefs.getBoolean("dyslexia", false)) }
    var plain by rememberSaveable { mutableStateOf(prefs.getBoolean("plain", false)) }
    var dataSaver by rememberSaveable { mutableStateOf(prefs.getBoolean("data_saver", false)) }
    var voiceOut by rememberSaveable { mutableStateOf(prefs.getBoolean("voice_out", false)) }
    var ask by rememberSaveable { mutableStateOf("") }
    var highlight by rememberSaveable { mutableStateOf(-1) }

    fun save(key: String, value: Boolean) = prefs.edit().putBoolean(key, value).apply()

    val lanes = Cascade.defaultLanes().map { it.copy(usedToday = usedCounts[it.id] ?: 0) }
    val next = Cascade.route(lanes, "general", mode)
    val saved = Cascade.estimatedSavedUsd(tasksDone, lanes.sumOf { it.costTodayUsd }, 0.40)
    val lineHeight = if (dyslexia) 30.sp else 20.sp
    val letterSpacing = if (dyslexia) 1.2.sp else 0.sp

    val tts = remember(context) { TextToSpeech(context) { } }
    DisposableEffect(tts) { onDispose { tts.shutdown() } }
    fun speak(text: String) {
        tts.language = if (spanish) Locale("es") else Locale.US
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "cascade")
    }

    val voiceLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val heard = result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            if (!heard.isNullOrBlank()) ask = heard
        }
    }

    Text(copy.title, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleLarge)
    Text(copy.subtitle, style = MaterialTheme.typography.bodyMedium,
        lineHeight = lineHeight, letterSpacing = letterSpacing)
    Row(Modifier.fillMaxWidth()) {
        FilterChip(selected = !spanish, onClick = { spanish = false; save("spanish", false) },
            label = { Text("English") })
        FilterChip(selected = spanish, onClick = { spanish = true; save("spanish", true) },
            label = { Text("Español") }, modifier = Modifier.padding(start = 8.dp))
    }

    Card(shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text(copy.saved, fontWeight = FontWeight.Bold)
            Text("$" + String.format(Locale.US, "%.2f", saved),
                style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            Text(copy.estimate, style = MaterialTheme.typography.bodySmall)
            if (next != null) Text("${copy.nextLane}: ${next.provider} · ${next.model}",
                style = MaterialTheme.typography.bodyMedium)
        }
    }

    Text(copy.budget, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
    Row(Modifier.fillMaxWidth()) {
        BudgetMode.entries.forEach { item ->
            FilterChip(
                selected = mode == item,
                onClick = {
                    modeName = item.name
                    prefs.edit().putString("mode", item.name).apply()
                },
                label = { Text(if (spanish) item.labelEs else item.labelEn) },
                modifier = Modifier.padding(end = 6.dp)
            )
        }
    }

    Text(copy.lanes, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
    lanes.forEach { lane ->
        LaneCard(lane, copy, spanish) {
            val updated = (usedCounts[lane.id] ?: 0) + 1
            usedCounts = usedCounts + (lane.id to updated)
            tasksDone += 1
            prefs.edit().putInt("used_${lane.id}", updated)
                .putInt("tasks_done", tasksDone).apply()
        }
    }
    Text(copy.manualNote, style = MaterialTheme.typography.bodySmall,
        lineHeight = lineHeight, letterSpacing = letterSpacing)

    OutlinedTextField(
        value = ask, onValueChange = { ask = it },
        modifier = Modifier.fillMaxWidth(),
        label = { Text(copy.ask) }, minLines = 2
    )
    Row(Modifier.fillMaxWidth()) {
        OutlinedButton(
            onClick = {
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                        RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (spanish) "es" else "en")
                }
                runCatching { voiceLauncher.launch(intent) }
            },
            modifier = Modifier.weight(1f).heightIn(min = 52.dp)
        ) { Text(copy.speak) }
        Button(
            onClick = { if (ask.isNotBlank()) speak(ask) },
            modifier = Modifier.weight(1f).padding(start = 8.dp).heightIn(min = 52.dp)
        ) { Text(copy.readAloud) }
    }

    val summary = if (plain) Cascade.plainLanguage(copy.summary) else copy.summary
    Cascade.readAloudSentences(summary).forEachIndexed { index, sentence ->
        OutlinedButton(
            onClick = { highlight = index; speak(sentence) },
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
        ) {
            Text((if (highlight == index) "▶ " else "") + sentence,
                lineHeight = lineHeight, letterSpacing = letterSpacing)
        }
    }

    Text(copy.accessibility, fontWeight = FontWeight.Bold,
        style = MaterialTheme.typography.titleMedium)
    ToggleRow(copy.dyslexia, dyslexia) { dyslexia = it; save("dyslexia", it) }
    ToggleRow(copy.plain, plain) { plain = it; save("plain", it) }
    ToggleRow(copy.voiceOut, voiceOut) { voiceOut = it; save("voice_out", it) }
    ToggleRow(copy.dataSaver, dataSaver) { dataSaver = it; save("data_saver", it) }
    if (dataSaver) Text(
        if (spanish) "Texto primero: sin imágenes ni voz automática; preguntas cortas y comprimidas."
        else "Text first: no auto images or voice; prompts stay short and compressed.",
        style = MaterialTheme.typography.bodySmall
    )
}

@Composable
private fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun LaneCard(lane: CascadeLane, copy: Copy, spanish: Boolean, onLogUse: () -> Unit) {
    Card(shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text("${lane.provider} · ${lane.model}", fontWeight = FontWeight.Bold)
            Text(
                (if (spanish) lane.connector.labelEs else lane.connector.labelEn) +
                    " · " + (if (lane.freeTier) "free / gratis" else "paid / de pago") +
                    " · $" + String.format(Locale.US, "%.2f", lane.costTodayUsd),
                style = MaterialTheme.typography.bodySmall
            )
            val ratio = lane.usageRatio
            if (ratio != null) {
                LinearProgressIndicator(progress = { ratio.toFloat() },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp))
                Text("${lane.usedToday} ${copy.used} · ${lane.remaining} ${copy.remaining}",
                    style = MaterialTheme.typography.bodySmall)
            } else {
                Text("${lane.usedToday} ${copy.used} · ${copy.unknownLimit}",
                    style = MaterialTheme.typography.bodySmall)
            }
            Text(copy.resetUnknown, style = MaterialTheme.typography.bodySmall)
            if (lane.softStopped) Text(copy.softStop,
                style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold)
            if (lane.autoRoutable) {
                OutlinedButton(onClick = onLogUse,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Text(copy.logUse)
                }
            }
        }
    }
}
