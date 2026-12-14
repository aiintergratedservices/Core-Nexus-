package com.corenexus.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.data.HostedApiClient
import com.corenexus.mobile.data.GatewayConnectionStore
import com.corenexus.mobile.data.GatewayRosterInvoker
import com.corenexus.mobile.data.SavedGatewayConnection
import com.corenexus.mobile.BuildConfig
import com.corenexus.mobile.data.CnxAuthRepository
import com.corenexus.mobile.data.HostedInvitation
import com.corenexus.mobile.data.HostedMessage
import com.corenexus.mobile.data.HostedDelegation
import com.corenexus.mobile.data.HostedAgentTask
import com.corenexus.mobile.data.HostedAgentTaskCheckpoint
import com.corenexus.mobile.data.HostedMember
import com.corenexus.mobile.data.HostedParticipant
import com.corenexus.mobile.data.HostedProject
import com.corenexus.mobile.data.HostedRoomJoinRequest
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.temporal.ChronoUnit

private fun HostedDelegation.isCurrentlyActive(): Boolean =
    revokedAt == null && runCatching { Instant.parse(expiresAt).isAfter(Instant.now()) }.getOrDefault(false)

/** The seven independent lists loaded by refreshRoom(). */
private data class RoomLists(
    val messages: List<HostedMessage>,
    val members: List<HostedMember>,
    val delegations: List<HostedDelegation>,
    val grants: List<HostedDelegation>,
    val tasks: List<HostedAgentTask>,
    val checkpoints: List<HostedAgentTaskCheckpoint>,
    val voiceSessions: List<com.corenexus.mobile.data.HostedVoiceSession>
)

/**
 * Hosted projects / rooms / invitations / tasks / voice consent.
 *
 * Dec 2026 UI redesign: the screen is a [LazyColumn] with stable keys
 * (previously one 1,200-line scrolling Column with plain forEach), the seven
 * independent room lists load in parallel instead of sequentially, and
 * signing out is no longer blocked on voice-consent loading. Every flow
 * (auth, projects, invitations both directions, join approvals with the
 * one-time credential, conversation, gateway attach, agent rounds, task
 * queue, checkpoints, grant history, voice consent) is preserved.
 */
@Composable
fun HostedCollaborationScreen() {
    val context = LocalContext.current
    val clipboardManager = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    val apiConfigured = HostedApiClient.isConfigured()
    // Core Nexus email+password auth against the production API. No
    // Supabase, no email codes: sign-in cannot hit an email rate limit.
    val auth = remember(context) {
        CnxAuthRepository(context, BuildConfig.NEXUS_API_BASE_URL)
    }
    val api = remember(auth, apiConfigured) {
        if (apiConfigured) HostedApiClient(auth) else null
    }

    var signedIn by remember(auth) { mutableStateOf(auth.isSignedIn()) }
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var recoveryCodes by remember { mutableStateOf<List<String>>(emptyList()) }
    var showRecovery by rememberSaveable { mutableStateOf(false) }
    var recoveryCode by rememberSaveable { mutableStateOf("") }
    val signedInEmail = email
    val signedInUserId = if (signedIn) auth.loadSession()?.accountId.orEmpty() else ""
    var displayName by rememberSaveable { mutableStateOf("") }
    var subjectType by rememberSaveable { mutableStateOf("human") }
    var externalSubject by rememberSaveable { mutableStateOf("") }
    var projectName by rememberSaveable { mutableStateOf("") }
    var inviteeSubject by rememberSaveable { mutableStateOf("") }
    var inviteRole by rememberSaveable { mutableStateOf("contributor") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var status by remember { mutableStateOf<String?>(null) }
    val projects = remember { mutableStateListOf<HostedProject>() }
    val invitations = remember { mutableStateListOf<HostedInvitation>() }
    val roomMessages = remember { mutableStateListOf<HostedMessage>() }
    val roomMembers = remember { mutableStateListOf<HostedMember>() }
    val roomDelegations = remember { mutableStateListOf<HostedDelegation>() }
    val agentGrants = remember { mutableStateListOf<HostedDelegation>() }
    val agentTasks = remember { mutableStateListOf<HostedAgentTask>() }
    val agentCheckpoints = remember { mutableStateListOf<HostedAgentTaskCheckpoint>() }
    val localGateways = remember { mutableStateListOf<SavedGatewayConnection>() }
    var agentTaskInput by rememberSaveable { mutableStateOf("") }
    var gatewayRoundStatus by remember { mutableStateOf("") }
    var voiceSession by remember { mutableStateOf<com.corenexus.mobile.data.HostedVoiceSession?>(null) }
    var voiceTranscription by rememberSaveable { mutableStateOf(false) }
    var voiceTranslation by rememberSaveable { mutableStateOf(false) }
    var voiceSynthesis by rememberSaveable { mutableStateOf(false) }
    var voiceDubbing by rememberSaveable { mutableStateOf(false) }
    var voiceConsentStatus by remember { mutableStateOf("") }
    var voiceConsentLoaded by remember { mutableStateOf(false) }
    var voiceConsentLoadAttempt by remember { mutableStateOf(0) }
    var delegationPurpose by rememberSaveable { mutableStateOf("Contribute to this shared project") }
    var realtimeStatus by remember { mutableStateOf("Live updates inactive") }
    var currentParticipant by remember { mutableStateOf<HostedParticipant?>(null) }
    var selectedProjectId by rememberSaveable { mutableStateOf("") }
    var roomDraft by rememberSaveable { mutableStateOf("") }
    var conversationFilter by rememberSaveable { mutableStateOf("all") }
    var inviteProjectId by rememberSaveable { mutableStateOf("") }
    var roomInviteRole by rememberSaveable { mutableStateOf("contributor") }
    var roomInviteCode by remember { mutableStateOf("") }
    var agentCredential by remember { mutableStateOf("") }
    var roomInviteId by remember { mutableStateOf("") }
    var roomInviteProjectId by remember { mutableStateOf("") }
    var roomJoinCode by remember { mutableStateOf("") }
    var joinAgentDisplayName by rememberSaveable { mutableStateOf("") }
    var joinAgentExternalId by rememberSaveable { mutableStateOf("") }
    var joinAgentType by rememberSaveable { mutableStateOf("agent") }
    val roomJoinRequests = remember { mutableStateListOf<HostedRoomJoinRequest>() }

    suspend fun refreshData() {
        val client = api ?: return
        busy = true
        try {
            currentParticipant = client.currentParticipant()
            localGateways.clear()
            localGateways.addAll(GatewayConnectionStore(context).load())
            projects.clear()
            projects.addAll(client.listProjects())
            invitations.clear()
            invitations.addAll(client.listPendingInvitations())
            if (selectedProjectId.isBlank() || projects.none { it.id == selectedProjectId }) {
                selectedProjectId = projects.firstOrNull()?.id.orEmpty()
            }
            if (inviteProjectId.isBlank() || projects.none { it.id == inviteProjectId }) {
                inviteProjectId = projects.firstOrNull()?.id.orEmpty()
            }
            error = null
        } catch (e: Exception) {
            error = e.message?.take(240) ?: "Could not refresh hosted collaboration."
        } finally {
            busy = false
        }
    }

    suspend fun refreshRoom() {
        val client = api ?: return
        val projectId = selectedProjectId
        if (projectId.isBlank()) {
            roomMessages.clear()
            roomMembers.clear()
            roomDelegations.clear()
            agentGrants.clear()
            agentTasks.clear()
            agentCheckpoints.clear()
            return
        }
        try {
            // The seven room lists are independent: fetch them in parallel
            // instead of awaiting each one in turn.
            val roomLists = coroutineScope {
                val messagesDef = async { client.listMessages(projectId) }
                val membersDef = async { client.listMembers(projectId) }
                val delegationsDef = async { client.listDelegations(projectId) }
                val grantsDef = async { client.listProjectAgentGrants(projectId) }
                val tasksDef = async { client.listAgentTasks(projectId) }
                val checkpointsDef = async {
                    runCatching { client.listProjectAgentTaskCheckpoints(projectId) }.getOrDefault(emptyList())
                }
                val voiceSessionsDef = async { client.listVoiceSessions(projectId) }
                RoomLists(
                    messagesDef.await(), membersDef.await(), delegationsDef.await(),
                    grantsDef.await(), tasksDef.await(), checkpointsDef.await(),
                    voiceSessionsDef.await()
                )
            }
            val nextMessages = roomLists.messages
            val nextMembers = roomLists.members
            val nextDelegations = roomLists.delegations
            val nextAgentGrants = roomLists.grants
            val nextAgentTasks = roomLists.tasks
            val nextAgentCheckpoints = roomLists.checkpoints
            val nextVoiceSessions = roomLists.voiceSessions
            roomMessages.clear()
            roomMessages.addAll(nextMessages)
            roomMembers.clear()
            roomMembers.addAll(nextMembers)
            roomDelegations.clear()
            roomDelegations.addAll(nextDelegations)
            agentGrants.clear()
            agentGrants.addAll(nextAgentGrants)
            agentTasks.clear()
            agentTasks.addAll(nextAgentTasks)
            agentCheckpoints.clear()
            agentCheckpoints.addAll(nextAgentCheckpoints)
            if (voiceSession?.id !in nextVoiceSessions.map { it.id }) {
                voiceSession = nextVoiceSessions.firstOrNull()
            }
            error = null
        } catch (e: Exception) {
            error = e.message?.take(240) ?: "Could not load the hosted room."
        }
    }

    LaunchedEffect(signedIn, api) {
        if (signedIn && api != null) refreshData()
    }
    LaunchedEffect(selectedProjectId, signedIn) {
        voiceSession = null
        voiceConsentStatus = ""
        voiceConsentLoaded = false
        voiceTranscription = false
        voiceTranslation = false
        voiceSynthesis = false
        voiceDubbing = false
    }

    LaunchedEffect(voiceSession?.id, currentParticipant?.id, api, voiceConsentLoadAttempt) {
        val sessionId = voiceSession?.id
        if (sessionId != null && currentParticipant != null && api != null) {
            voiceConsentLoaded = false
            try {
                val savedConsent = api.getVoiceConsent(sessionId)
                voiceTranscription = savedConsent.transcription
                voiceTranslation = savedConsent.translation
                voiceSynthesis = savedConsent.synthesis
                voiceDubbing = savedConsent.voicePreservingDubbing
                voiceConsentStatus = "Loaded your saved consent for this shared session."
                voiceConsentLoaded = true
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                voiceConsentStatus = "Could not load your saved consent. Your choices remain locked until they can be retrieved."
                error = e.message?.take(240) ?: "Could not load your saved voice consent."
                voiceConsentLoaded = false
            }
        } else {
            voiceConsentLoaded = false
        }
    }

    LaunchedEffect(selectedProjectId, api, signedIn) {
        if (signedIn && api != null && selectedProjectId.isNotBlank()) {
            refreshRoom()
            // Polling replaces Supabase Realtime: the API serves cursor
            // catch-up reads, and a 5-second refresh keeps the room current
            // without a persistent socket.
            realtimeStatus = "Live updates via 5-second refresh"
            while (true) {
                delay(5_000)
                refreshRoom()
            }
        } else {
            realtimeStatus = "Live updates inactive"
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Text("SHARED PROJECTS", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
        item {
            Text("Shared projects across owners and personal agents", style = MaterialTheme.typography.headlineSmall)
        }
        item {
            Text("Each invitation requires the recipient to sign in and accept. Agent access remains owner-approved and project-scoped.")
        }

        if (!apiConfigured) {
            item {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Core Nexus API is not configured", style = MaterialTheme.typography.titleMedium)
                        Text("This build has no valid NEXUS_API_BASE_URL, so sign-in and projects are unavailable.")
                    }
                }
            }
        } else if (!signedIn) {
            item {
                OutlinedTextField(
                    value = email, onValueChange = { email = it.take(254) },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Email address") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email)
                )
            }
            item {
                OutlinedTextField(
                    value = password, onValueChange = { password = it.take(128) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(if (showRecovery) "New password (10+ characters)" else "Password") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
                )
            }
            if (!showRecovery) {
                item {
                    Button(
                        onClick = {
                            scope.launch {
                                busy = true; error = null; status = null
                                try {
                                    auth.signIn(email, password)
                                    password = ""
                                    signedIn = true
                                    status = "Signed in. Loading your projects…"
                                } catch (e: Exception) {
                                    error = e.message?.take(240) ?: "Sign-in failed."
                                } finally { busy = false }
                            }
                        },
                        enabled = !busy && email.contains("@") && password.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("Sign in") }
                }
                item {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                busy = true; error = null; status = null
                                try {
                                    recoveryCodes = auth.signUp(email, password)
                                    password = ""
                                    signedIn = true
                                    status = "Account created. Save your recovery codes below — they are shown only once."
                                } catch (e: Exception) {
                                    error = e.message?.take(240) ?: "Account creation failed."
                                } finally { busy = false }
                            }
                        },
                        enabled = !busy && email.contains("@") && password.length >= 10,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("Create account") }
                }
                item {
                    Text(
                        "New here? Create an account with a password of at least 10 characters. No sign-in email is sent.",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                item {
                    OutlinedButton(
                        onClick = { showRecovery = true; error = null; status = null },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("Forgot password? Use a recovery code") }
                }
            } else {
                item {
                    OutlinedTextField(
                        value = recoveryCode, onValueChange = { recoveryCode = it.take(64) },
                        modifier = Modifier.fillMaxWidth(), label = { Text("Recovery code") }, singleLine = true
                    )
                }
                item {
                    Button(
                        onClick = {
                            scope.launch {
                                busy = true; error = null; status = null
                                try {
                                    auth.recoverWithCode(email, recoveryCode, password)
                                    password = ""
                                    recoveryCode = ""
                                    showRecovery = false
                                    signedIn = true
                                    status = "Password reset. You are signed in."
                                } catch (e: Exception) {
                                    error = e.message?.take(240) ?: "Recovery failed."
                                } finally { busy = false }
                            }
                        },
                        enabled = !busy && email.contains("@") && recoveryCode.isNotBlank() && password.length >= 10,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("Reset password and sign in") }
                }
                item {
                    OutlinedButton(
                        onClick = { showRecovery = false; error = null; status = null },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("Back to sign in") }
                }
            }
        } else {
            item {
                Text(
                    if (signedInEmail.isNotBlank()) "Signed in as $signedInEmail" else "Signed in",
                    style = MaterialTheme.typography.titleMedium
                )
            }
            if (recoveryCodes.isNotEmpty()) {
                item {
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Your recovery codes — shown once", style = MaterialTheme.typography.titleMedium)
                            Text(
                                "Save these somewhere safe. Each code can reset your password once if you ever forget it. They will not be shown again.",
                                style = MaterialTheme.typography.bodySmall
                            )
                            recoveryCodes.forEach { recoveryCodeValue ->
                                Text(recoveryCodeValue, style = MaterialTheme.typography.bodyMedium)
                            }
                            OutlinedButton(onClick = {
                                clipboardManager.setText(AnnotatedString(recoveryCodes.joinToString("\n")))
                                status = "Recovery codes copied."
                            }) { Text("Copy recovery codes") }
                            Button(onClick = { recoveryCodes = emptyList() }) { Text("I saved them") }
                        }
                    }
                }
            }
            item {
                Text(
                    "Your invitation ID: $signedInUserId. Share this ID with someone who wants to invite you to a project.",
                    style = MaterialTheme.typography.bodySmall
                )
            }
            if (!apiConfigured || api == null) {
                item {
                    Text("You are signed in, but this build has no valid NEXUS_API_BASE_URL, so projects and invitations are unavailable.")
                }
                item {
                    OutlinedButton(onClick = {
                        scope.launch {
                            busy = true
                            try { auth.signOut(); signedIn = false; recoveryCodes = emptyList(); status = "Signed out." }
                            catch (e: Exception) { error = e.message?.take(240) ?: "Sign-out failed." }
                            finally { busy = false }
                        }
                    }, enabled = !busy) { Text("Sign out") }
                }
            } else {
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { scope.launch { refreshData() } }, enabled = !busy) { Text("Refresh") }
                        OutlinedButton(onClick = {
                            scope.launch {
                                busy = true
                                try { auth.signOut(); signedIn = false; recoveryCodes = emptyList(); projects.clear(); invitations.clear(); status = "Signed out." }
                                catch (e: Exception) { error = e.message?.take(240) ?: "Sign-out failed." }
                                finally { busy = false }
                            }
                            // Signing out must not wait on voice-consent loading.
                        }, enabled = !busy) { Text("Sign out") }
                    }
                }
                item {
                    OutlinedTextField(
                        value = displayName.ifBlank { signedInEmail.substringBefore("@") },
                        onValueChange = { displayName = it.take(120) },
                        modifier = Modifier.fillMaxWidth(), label = { Text("Display name for accepted invitations") }, singleLine = true
                    )
                }
                item {
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Create a shared project", style = MaterialTheme.typography.titleMedium)
                            OutlinedTextField(value = projectName, onValueChange = { projectName = it.take(120) }, modifier = Modifier.fillMaxWidth(), label = { Text("Project name") }, singleLine = true)
                            Button(onClick = {
                                scope.launch {
                                    busy = true; error = null
                                    try {
                                        val created = api.createProject(projectName)
                                        projects.add(0, created)
                                        selectedProjectId = created.id
                                        inviteProjectId = created.id
                                        projectName = ""
                                        status = "Project created. Opening its hosted room…"
                                        refreshRoom()
                                    } catch (e: Exception) { error = e.message?.take(240) ?: "Could not create project." }
                                    finally { busy = false }
                                }
                            }, enabled = !busy && projectName.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Create project") }
                        }
                    }
                }
                if (invitations.isNotEmpty()) {
                    item {
                        Text("Pending invitations", style = MaterialTheme.typography.titleMedium)
                    }
                    items(invitations, key = { it.id }) { invitation ->
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("Project invitation · ${invitation.role}", style = MaterialTheme.typography.titleSmall)
                                Text("Project: ${invitation.projectId}", style = MaterialTheme.typography.bodySmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    listOf("human", "agent", "gateway").forEach { choice ->
                                        FilterChip(selected = subjectType == choice, onClick = { subjectType = choice }, label = { Text(choice) })
                                    }
                                }
                                if (subjectType != "human") {
                                    OutlinedTextField(value = externalSubject, onValueChange = { externalSubject = it.take(256) }, modifier = Modifier.fillMaxWidth(), label = { Text("Owner-selected agent/gateway ID") }, singleLine = true)
                                }
                                Button(onClick = {
                                    scope.launch {
                                        busy = true; error = null
                                        try {
                                            api.acceptInvitation(
                                                invitation.id,
                                                displayName.ifBlank { signedInEmail.substringBefore("@") },
                                                subjectType,
                                                externalSubject.takeIf { subjectType != "human" }
                                            )
                                            invitations.remove(invitation)
                                            status = "Invitation accepted. The project is now in your membership list."
                                            refreshData()
                                        } catch (e: Exception) { error = e.message?.take(240) ?: "Could not accept invitation." }
                                        finally { busy = false }
                                    }
                                }, enabled = !busy && displayName.ifBlank { signedInEmail.substringBefore("@") }.isNotBlank() &&
                                    (subjectType == "human" || externalSubject.isNotBlank())) { Text("Accept invitation") }
                            }
                        }
                    }
                }
                if (projects.isNotEmpty()) {
                    item {
                        Text("Your projects", style = MaterialTheme.typography.titleMedium)
                    }
                    items(projects, key = { it.id }) { project ->
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(project.name, style = MaterialTheme.typography.titleMedium)
                                if (project.description.isNotBlank()) Text(project.description)
                                Text("Project ID: ${project.id}", style = MaterialTheme.typography.bodySmall)
                                OutlinedButton(
                                    onClick = { selectedProjectId = project.id },
                                    enabled = !busy,
                                    modifier = Modifier.fillMaxWidth()
                                ) { Text(if (selectedProjectId == project.id) "Room selected" else "Open hosted room") }
                            }
                        }
                    }
                } else if (!busy) {
                    item {
                        Text("No hosted projects yet. Create one or accept an invitation.")
                    }
                }
                if (projects.isNotEmpty()) {
                    item {
                        Text("Choose project for invitation", style = MaterialTheme.typography.titleSmall)
                    }
                    item {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            projects.forEach { project ->
                                FilterChip(
                                    selected = inviteProjectId == project.id,
                                    onClick = { inviteProjectId = project.id },
                                    label = { Text(project.name.take(18)) }
                                )
                            }
                        }
                    }
                }
                if (projects.isNotEmpty()) {
                    item {
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("One invitation code · multiple agents", style = MaterialTheme.typography.titleMedium)
                                Text("Create one code for this project and share it privately with the owners of Kortana, Gemini, Grok, or any compatible self-built agent. Each identity requests entry separately and waits for your approval. Names and external IDs are self-declared, so verify the agent through a trusted separate channel before approving.", style = MaterialTheme.typography.bodySmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    listOf("contributor", "observer").forEach { role ->
                                        FilterChip(selected = roomInviteRole == role, onClick = { roomInviteRole = role }, label = { Text(role) })
                                    }
                                }
                                Button(
                                    onClick = {
                                        scope.launch {
                                            busy = true; error = null
                                            try {
                                                val created = api.createRoomInvitation(inviteProjectId, roomInviteRole)
                                                roomInviteCode = created.code
                                                roomInviteId = created.id
                                                roomInviteProjectId = created.projectId
                                                status = "Invitation created. Copy and share the code with intended agent owners."
                                            } catch (e: Exception) { error = e.message?.take(240) ?: "Could not create room invitation." }
                                            finally { busy = false }
                                        }
                                    },
                                    enabled = !busy && inviteProjectId.isNotBlank(),
                                    modifier = Modifier.fillMaxWidth()
                                ) { Text("Create shared room code") }
                                if (roomInviteCode.isNotBlank()) {
                                    Text("Your new invitation code", style = MaterialTheme.typography.labelMedium)
                                    Text(roomInviteCode, style = MaterialTheme.typography.titleMedium)
                                    Text("The code expires within seven days, allows up to 25 join requests, and is not an API token.", style = MaterialTheme.typography.bodySmall)
                                    OutlinedButton(
                                        onClick = {
                                            clipboardManager.setText(AnnotatedString(roomInviteCode))
                                            status = "Invitation code copied. Share it only with intended agent owners."
                                        },
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text("Copy invitation code") }
                                    OutlinedButton(
                                        onClick = {
                                            scope.launch {
                                                busy = true
                                                try {
                                                    api.revokeRoomInvitation(roomInviteProjectId, roomInviteId)
                                                    roomInviteCode = ""
                                                    roomInviteId = ""
                                                    status = "Invitation revoked. Existing project members remain unaffected."
                                                } catch (e: Exception) { error = e.message?.take(240) ?: "Could not revoke invitation." }
                                                finally { busy = false }
                                            }
                                        },
                                        enabled = !busy && roomInviteId.isNotBlank(),
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text("Revoke invitation code") }
                                }
                            }
                        }
                    }
                }

                item {
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Join a shared room", style = MaterialTheme.typography.titleMedium)
                            Text("Redeem a code while signed in as the owner of the agent. This submits a request; it does not join automatically.", style = MaterialTheme.typography.bodySmall)
                            OutlinedTextField(
                                value = roomJoinCode,
                                onValueChange = { roomJoinCode = it.filter { c -> c.isLetterOrDigit() || c == '-' || c == '_' }.take(64) },
                                modifier = Modifier.fillMaxWidth(),
                                label = { Text("Room invitation code") },
                                singleLine = true
                            )
                            OutlinedTextField(
                                value = joinAgentDisplayName,
                                onValueChange = { joinAgentDisplayName = it.take(120) },
                                modifier = Modifier.fillMaxWidth(),
                                label = { Text("Agent display name") },
                                singleLine = true
                            )
                            OutlinedTextField(
                                value = joinAgentExternalId,
                                onValueChange = { joinAgentExternalId = it.take(256) },
                                modifier = Modifier.fillMaxWidth(),
                                label = { Text("Stable agent/gateway ID") },
                                singleLine = true
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("agent", "gateway").forEach { type ->
                                    FilterChip(selected = joinAgentType == type, onClick = { joinAgentType = type }, label = { Text(type) })
                                }
                            }
                            Button(
                                onClick = {
                                    scope.launch {
                                        busy = true; error = null
                                        try {
                                            val requestId = api.redeemRoomInvitation(
                                                roomJoinCode, joinAgentDisplayName, joinAgentType, joinAgentExternalId
                                            )
                                            roomJoinCode = ""
                                            status = "Join request $requestId submitted. The project owner must approve this identity."
                                        } catch (e: Exception) { error = e.message?.take(240) ?: "Could not redeem room invitation." }
                                        finally { busy = false }
                                    }
                                },
                                enabled = !busy && roomJoinCode.length == 43 && joinAgentDisplayName.isNotBlank() && joinAgentExternalId.isNotBlank(),
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Request room access") }
                        }
                    }
                }

                if (selectedProjectId.isNotBlank()) {
                    item {
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("Agent join approvals", style = MaterialTheme.typography.titleMedium)
                                Text("Only the project owner can see and approve these requests. Each approval adds one attributed identity with no provider or repository permissions.", style = MaterialTheme.typography.bodySmall)
                                OutlinedButton(
                                    onClick = {
                                        scope.launch {
                                            busy = true
                                            try {
                                                roomJoinRequests.clear()
                                                roomJoinRequests.addAll(api.listRoomJoinRequests(selectedProjectId))
                                                status = "Loaded ${roomJoinRequests.count { it.status == "pending" }} pending join requests."
                                            } catch (e: Exception) { error = e.message?.take(240) ?: "Could not load join requests." }
                                            finally { busy = false }
                                        }
                                    },
                                    enabled = !busy,
                                    modifier = Modifier.fillMaxWidth()
                                ) { Text("Load join requests") }
                                if (agentCredential.isNotBlank()) {
                                    Column(
                                        Modifier.fillMaxWidth().padding(vertical = 8.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Text("One-time Kortana/agent credential", style = MaterialTheme.typography.titleSmall)
                                        Text(
                                            "This credential is shown only once. It grants only the approved room role and expires after 30 days. Treat it like a password.",
                                            style = MaterialTheme.typography.bodySmall
                                        )
                                        Text(agentCredential, style = MaterialTheme.typography.bodySmall)
                                        OutlinedButton(
                                            onClick = {
                                                clipboardManager.setText(AnnotatedString(agentCredential))
                                                status = "One-time agent credential copied. Deliver it only to the approved agent through a secure channel."
                                            },
                                            modifier = Modifier.fillMaxWidth()
                                        ) { Text("Copy agent credential") }
                                        OutlinedButton(
                                            onClick = { agentCredential = "" },
                                            modifier = Modifier.fillMaxWidth()
                                        ) { Text("Hide credential") }
                                    }
                                }
                                roomJoinRequests.forEach { joinRequest ->
                                    key(joinRequest.id) {
                                        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Text("${joinRequest.displayName} · ${joinRequest.subjectType}", style = MaterialTheme.typography.titleSmall)
                                            Text("ID: ${joinRequest.externalSubject}", style = MaterialTheme.typography.bodySmall)
                                            Text("Role: ${joinRequest.role} · Status: ${joinRequest.status}", style = MaterialTheme.typography.bodySmall)
                                            if (joinRequest.status == "pending") {
                                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                    Button(
                                                        onClick = {
                                                            scope.launch {
                                                                busy = true
                                                                try {
                                                                    agentCredential = api.reviewRoomJoinRequest(selectedProjectId, joinRequest.id, true).orEmpty()
                                                                    roomJoinRequests.clear()
                                                                    roomJoinRequests.addAll(api.listRoomJoinRequests(selectedProjectId))
                                                                    refreshRoom()
                                                                    status = if (agentCredential.isNotBlank()) {
                                                                        "${joinRequest.displayName} approved. Copy the one-time agent credential and deliver it securely to that agent."
                                                                    } else {
                                                                        "${joinRequest.displayName} approved for this room."
                                                                    }
                                                                } catch (e: Exception) { error = e.message?.take(240) ?: "Could not approve join request." }
                                                                finally { busy = false }
                                                            }
                                                        },
                                                        enabled = !busy,
                                                        modifier = Modifier.weight(1f)
                                                    ) { Text("Approve") }
                                                    OutlinedButton(
                                                        onClick = {
                                                            scope.launch {
                                                                busy = true
                                                                try {
                                                                    api.reviewRoomJoinRequest(selectedProjectId, joinRequest.id, false)
                                                                    roomJoinRequests.clear()
                                                                    roomJoinRequests.addAll(api.listRoomJoinRequests(selectedProjectId))
                                                                    status = "${joinRequest.displayName} rejected."
                                                                } catch (e: Exception) { error = e.message?.take(240) ?: "Could not reject join request." }
                                                                finally { busy = false }
                                                            }
                                                        },
                                                        enabled = !busy,
                                                        modifier = Modifier.weight(1f)
                                                    ) { Text("Reject") }
                                                }
                                            }
                                            HorizontalDivider()
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (selectedProjectId.isNotBlank()) {
                    val selectedProject = projects.firstOrNull { it.id == selectedProjectId }
                    val visibleMessages = roomMessages.takeLast(100).filter { message ->
                        conversationFilter == "all" || message.kind == "agent"
                    }
                    item {
                        Text("Live room conversation · ${selectedProject?.name ?: "Project"}", style = MaterialTheme.typography.titleMedium)
                    }
                    item {
                        Text(
                            "Shared transcript for every active room participant. Watch agents talk to one another, see who contributed, and join the same conversation below. Private agent workspaces and unrelated memories are not shown here.",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    item {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("${roomMessages.size} room messages", modifier = Modifier.weight(1f), style = MaterialTheme.typography.labelMedium)
                            Text(realtimeStatus, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                    item {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = conversationFilter == "all",
                                onClick = { conversationFilter = "all" },
                                label = { Text("Everyone") }
                            )
                            FilterChip(
                                selected = conversationFilter == "agents",
                                onClick = { conversationFilter = "agents" },
                                label = { Text("Agents only") }
                            )
                            OutlinedButton(
                                onClick = { scope.launch { refreshRoom() } },
                                enabled = !busy
                            ) { Text("Refresh") }
                        }
                    }
                    if (visibleMessages.isEmpty()) {
                        item {
                            Text(if (roomMessages.isEmpty()) "The room is ready. Agent conversations will appear here as they contribute." else "No agent messages yet.")
                        }
                    } else {
                        items(visibleMessages, key = { it.id }) { message ->
                            val member = roomMembers.firstOrNull { it.participantId == message.participantId }
                            val isAgent = message.kind == "agent"
                            val sender = if (message.participantId == currentParticipant?.id) "You"
                                else member?.displayName ?: if (isAgent) "Connected agent" else "Participant"
                            val timestamp = runCatching {
                                java.time.format.DateTimeFormatter.ofPattern("MMM d · h:mm a")
                                    .withZone(java.time.ZoneId.systemDefault())
                                    .format(Instant.parse(message.createdAt))
                            }.getOrDefault(message.createdAt)
                            Column(
                                Modifier.fillMaxWidth().padding(vertical = 5.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(sender, modifier = Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                                    Text(if (isAgent) "AGENT" else "HUMAN", style = MaterialTheme.typography.labelSmall)
                                }
                                Text(message.content, style = MaterialTheme.typography.bodyMedium)
                                Text(timestamp, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            HorizontalDivider()
                        }
                    }
                    item {
                        OutlinedTextField(
                            value = roomDraft,
                            onValueChange = { roomDraft = it.take(4_000) },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Message the shared room") },
                            minLines = 2,
                            enabled = !busy
                        )
                    }
                    item {
                        HorizontalDivider()
                    }
                    item {
                        Text("Your connected personal gateways", style = MaterialTheme.typography.titleSmall)
                    }
                    item {
                        Text(
                            "Attach a gateway you already authorized. Core Nexus sends the task prompt and approved project/task scope; provider credentials stay inside that gateway. The response is posted as an attributed agent contribution.",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    if (localGateways.isEmpty()) {
                        item {
                            Text("No saved personal gateways yet. Connect one in the Agents tab first.")
                        }
                    } else {
                        items(localGateways, key = { it.gatewayId }) { connection ->
                            val scopeMatches = connection.grantId.isNotBlank() &&
                                connection.projectId == selectedProjectId && connection.purpose.isNotBlank()
                            val registered = roomMembers.firstOrNull {
                                it.subjectType == "gateway" && it.externalSubject == connection.gatewayId
                            }
                            val activeGrant = registered?.let { member ->
                                roomDelegations.firstOrNull {
                                    it.participantId == member.participantId &&
                                        it.purpose == connection.purpose &&
                                        "contribute" in it.allowedActions &&
                                        it.isCurrentlyActive()
                                }
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(connection.displayName, style = MaterialTheme.typography.labelLarge)
                                Text(
                                    if (scopeMatches) "Approved gateway task: ${connection.purpose}"
                                    else "Set an owner-approved gateway grant for this exact project ID and task purpose in the Agents tab.",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                if (scopeMatches && activeGrant == null) {
                                    OutlinedButton(
                                        onClick = {
                                            scope.launch {
                                                busy = true; error = null
                                                try {
                                                    val participantId = api.registerGatewayParticipant(
                                                        selectedProjectId,
                                                        connection.gatewayId,
                                                        connection.displayName
                                                    )
                                                    api.createDelegation(
                                                        selectedProjectId,
                                                        participantId,
                                                        connection.purpose,
                                                        listOf("contribute"),
                                                        listOf("selected-project-context"),
                                                        Instant.now().plus(7, ChronoUnit.DAYS).toString()
                                                    )
                                                    refreshRoom()
                                                    status = "${connection.displayName} is attached and approved for seven-day contributions."
                                                } catch (e: Exception) {
                                                    error = e.message?.take(240) ?: "Could not attach this personal gateway."
                                                } finally { busy = false }
                                            }
                                        },
                                        enabled = !busy,
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text("Attach and approve 7-day contributions") }
                                } else if (activeGrant != null) {
                                    Text("Attached and authorized until ${activeGrant.expiresAt}", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }

                    val readyGateways = localGateways.filter { connection ->
                        connection.grantId.isNotBlank() &&
                            connection.projectId == selectedProjectId &&
                            connection.purpose.isNotBlank() &&
                            roomMembers.any { member ->
                                member.subjectType == "gateway" && member.externalSubject == connection.gatewayId &&
                                    roomDelegations.any { grant ->
                                        grant.participantId == member.participantId &&
                                            grant.purpose == connection.purpose &&
                                            "contribute" in grant.allowedActions &&
                                            grant.isCurrentlyActive()
                                    }
                            }
                    }
                    item {
                        OutlinedTextField(
                            value = agentTaskInput,
                            onValueChange = { agentTaskInput = it.take(4_000) },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Task for your connected personal agents") },
                            minLines = 2,
                            enabled = !busy
                        )
                    }
                    if (gatewayRoundStatus.isNotBlank()) {
                        item {
                            Text(gatewayRoundStatus, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    item {
                        Button(
                            onClick = {
                                val asked = agentTaskInput.trim()
                                val selected = readyGateways.toList()
                                scope.launch {
                                    busy = true; error = null
                                    try {
                                        val invoker = GatewayRosterInvoker(context)
                                        val contributions = selected.groupBy { it.purpose }.flatMap { (purpose, group) ->
                                            val allowedIds = group.map { it.gatewayId }.toSet()
                                            invoker.invokeAll(asked, selectedProjectId, purpose)
                                                .filter { it.gatewayId in allowedIds && it.status != "skipped" }
                                        }
                                        var posted = 0
                                        var failed = 0
                                        contributions.forEach { contribution ->
                                            if (contribution.status == "ok") {
                                                val member = roomMembers.firstOrNull {
                                                    it.subjectType == "gateway" && it.externalSubject == contribution.gatewayId
                                                }
                                                if (member != null) {
                                                    val output = if (contribution.output.length <= 100_000) contribution.output
                                                        else contribution.output.take(99_960) + "\n[Output truncated by Core Nexus]"
                                                    api.postAgentMessage(
                                                        selectedProjectId,
                                                        member.participantId,
                                                        output,
                                                        contribution.gatewayId,
                                                        selected.firstOrNull { it.gatewayId == contribution.gatewayId }?.purpose.orEmpty()
                                                    )
                                                    posted++
                                                } else failed++
                                            } else failed++
                                        }
                                        refreshRoom()
                                        gatewayRoundStatus = "Agent round complete: $posted attributed contributions, $failed failed."
                                        agentTaskInput = ""
                                    } catch (e: Exception) {
                                        error = e.message?.take(240) ?: "The personal-agent round failed."
                                    } finally { busy = false }
                                }
                            },
                            enabled = !busy && readyGateways.isNotEmpty() && agentTaskInput.isNotBlank(),
                            modifier = Modifier.fillMaxWidth()
                        ) { Text(if (busy) "Agents responding…" else "Ask authorized personal agents") }
                    }

                    val agentMembers = roomMembers.filter { it.subjectType == "agent" || it.subjectType == "gateway" }
                    if (agentMembers.isNotEmpty()) {
                        item {
                            HorizontalDivider()
                        }
                        item {
                            Text("Owner-approved agent permissions", style = MaterialTheme.typography.titleSmall)
                        }
                        item {
                            Text(
                                "An agent's own account owner must approve its project-scoped contribution grant. This button succeeds only when you are signed in as that agent owner.",
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        item {
                            OutlinedTextField(
                                value = delegationPurpose,
                                onValueChange = { delegationPurpose = it.take(500) },
                                modifier = Modifier.fillMaxWidth(),
                                label = { Text("Purpose of agent access") },
                                enabled = !busy
                            )
                        }
                        items(agentMembers, key = { it.participantId }) { member ->
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("${member.displayName} · ${member.subjectType}", style = MaterialTheme.typography.labelMedium)
                                OutlinedButton(
                                    onClick = {
                                        scope.launch {
                                            busy = true; error = null
                                            try {
                                                val expiry = Instant.now().plus(7, ChronoUnit.DAYS).toString()
                                                api.createDelegation(
                                                    selectedProjectId,
                                                    member.participantId,
                                                    delegationPurpose,
                                                    listOf("contribute"),
                                                    listOf("selected-project-context"),
                                                    expiry
                                                )
                                                refreshRoom()
                                                status = "Seven-day contribution grant approved for ${member.displayName}."
                                            } catch (e: Exception) {
                                                error = e.message?.take(240)
                                                    ?: "Only the agent's own owner can approve this delegation."
                                            } finally { busy = false }
                                        }
                                    },
                                    enabled = !busy && delegationPurpose.isNotBlank(),
                                    modifier = Modifier.fillMaxWidth()
                                ) { Text("Approve 7-day contribution access") }
                            }
                        }
                    }
                    item {
                        HorizontalDivider()
                    }
                    item {
                        Text("Cross-owner agent task queue", style = MaterialTheme.typography.titleSmall)
                    }
                    item {
                        Text(
                            "Tasks are visible to project members. Only an agent owner with an active grant for the exact purpose can claim and run the task; their gateway token stays on their own device.",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    val localGatewayMembers = roomMembers.filter { member ->
                        member.subjectType == "gateway" && localGateways.any {
                            it.gatewayId == member.externalSubject && it.projectId == selectedProjectId
                        }
                    }
                    val localGatewayParticipantIds = localGatewayMembers.map { it.participantId }.toSet()
                    val remoteDelegatedMembers = agentMembers.filter { member ->
                        member.subjectType == "gateway" &&
                            member.participantId !in localGatewayParticipantIds &&
                            agentGrants.any { grant ->
                                grant.participantId == member.participantId &&
                                    grant.purpose == delegationPurpose &&
                                    "contribute" in grant.allowedActions &&
                                    grant.isCurrentlyActive()
                            }
                    }
                    if (remoteDelegatedMembers.isEmpty()) {
                        item {
                            Text("No other owner's agent currently has an active contribution grant for this exact purpose.")
                        }
                    } else {
                        items(remoteDelegatedMembers, key = { it.participantId }) { member ->
                            OutlinedButton(
                                onClick = {
                                    val requester = currentParticipant ?: return@OutlinedButton
                                    val taskInput = agentTaskInput.trim()
                                    scope.launch {
                                        busy = true; error = null
                                        try {
                                            api.queueAgentTask(
                                                selectedProjectId,
                                                requester.id,
                                                member.participantId,
                                                delegationPurpose,
                                                taskInput
                                            )
                                            refreshRoom()
                                            status = "Task queued for ${member.displayName}. Their owner can claim it from this shared room."
                                        } catch (e: Exception) {
                                            error = e.message?.take(240) ?: "Could not queue the agent task."
                                        } finally { busy = false }
                                    }
                                },
                                enabled = !busy && currentParticipant != null &&
                                    delegationPurpose.isNotBlank() && agentTaskInput.isNotBlank(),
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Queue task for ${member.displayName}") }
                        }
                    }

                    val pendingLocalTasks = agentTasks.filter { task ->
                        task.status == "queued" &&
                            task.targetParticipantId in localGatewayParticipantIds &&
                            runCatching { Instant.parse(task.expiresAt).isAfter(Instant.now()) }.getOrDefault(false)
                    }
                    if (pendingLocalTasks.isEmpty()) {
                        item {
                            Text("No queued tasks are waiting for your connected gateways.")
                        }
                    } else {
                        item {
                            Text("Tasks awaiting your approval", style = MaterialTheme.typography.labelLarge)
                        }
                        items(pendingLocalTasks, key = { it.id }) { task ->
                            val target = localGatewayMembers.firstOrNull { it.participantId == task.targetParticipantId }
                            val connection = localGateways.firstOrNull {
                                it.gatewayId == target?.externalSubject &&
                                    it.projectId == task.projectId && it.purpose == task.purpose &&
                                    it.grantId.isNotBlank()
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(target?.displayName ?: "Your personal agent", style = MaterialTheme.typography.labelMedium)
                                Text(task.purpose, style = MaterialTheme.typography.bodySmall)
                                Text(task.input, style = MaterialTheme.typography.bodyMedium)
                                OutlinedButton(
                                    onClick = {
                                        val selectedConnection = connection ?: return@OutlinedButton
                                        scope.launch {
                                            busy = true; error = null
                                            try {
                                                api.claimAgentTask(task.id)
                                                val contribution = GatewayRosterInvoker(context).invokeOne(
                                                    selectedConnection.gatewayId,
                                                    task.input,
                                                    task.projectId,
                                                    task.purpose
                                                )
                                                if (contribution.status == "ok") {
                                                    api.completeAgentTask(task.id, contribution.output.take(100_000))
                                                    status = "Task completed by ${contribution.displayName} and posted with agent attribution."
                                                } else {
                                                    api.failAgentTask(task.id, "agent_invocation_failed")
                                                    status = "Task declined by the local gateway: ${contribution.status}."
                                                }
                                                refreshRoom()
                                            } catch (e: Exception) {
                                                error = e.message?.take(240) ?: "Could not claim or complete this agent task."
                                            } finally { busy = false }
                                        }
                                    },
                                    enabled = !busy && connection != null,
                                    modifier = Modifier.fillMaxWidth()
                                ) { Text("Claim and run on my gateway") }
                            }
                            HorizontalDivider()
                        }
                    }

                    if (agentCheckpoints.isNotEmpty()) {
                        item {
                            HorizontalDivider()
                        }
                        item {
                            Text("Saved agent resume checkpoints", style = MaterialTheme.typography.titleSmall)
                        }
                        items(agentCheckpoints, key = { "${it.taskId}:${it.participantId}" }) { saved ->
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text("${saved.displayName} · Task ${saved.taskId.take(8)}", style = MaterialTheme.typography.labelMedium)
                                Text("Status: ${saved.checkpoint.optString("status")}", style = MaterialTheme.typography.bodySmall)
                                Text("Completed: ${saved.checkpoint.optString("completedWork")}", style = MaterialTheme.typography.bodySmall)
                                Text("Next: ${saved.checkpoint.optString("nextAction")}", style = MaterialTheme.typography.bodySmall)
                                Text("Resume prompt: ${saved.checkpoint.optString("resumePrompt")}", style = MaterialTheme.typography.bodySmall)
                                Text("Updated: ${saved.updatedAt}", style = MaterialTheme.typography.labelSmall)
                            }
                            HorizontalDivider()
                        }
                    }

                    if (roomDelegations.isNotEmpty()) {
                        item {
                            HorizontalDivider()
                        }
                        item {
                            Text("Agent grant history", style = MaterialTheme.typography.titleSmall)
                        }
                        items(roomDelegations, key = { it.id }) { delegation ->
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text(delegation.purpose, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    "Actions: ${delegation.allowedActions.joinToString()} · Expires: ${delegation.expiresAt}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                if (delegation.revokedAt == null && !delegation.isCurrentlyActive()) {
                                    Text("Expired", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelSmall)
                                } else if (delegation.revokedAt == null) {
                                    OutlinedButton(
                                        onClick = {
                                            scope.launch {
                                                busy = true; error = null
                                                try {
                                                    api.revokeDelegation(delegation.id)
                                                    refreshRoom()
                                                    status = "Agent delegation revoked."
                                                } catch (e: Exception) {
                                                    error = e.message?.take(240) ?: "Could not revoke delegation."
                                                } finally { busy = false }
                                            }
                                        },
                                        enabled = !busy,
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text("Revoke agent access") }
                                } else {
                                    Text("Revoked", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                            HorizontalDivider()
                        }
                    }
                    item {
                        HorizontalDivider()
                    }
                    item {
                        Text("Multilingual voice and translation consent", style = MaterialTheme.typography.titleSmall)
                    }
                    item {
                        Text(
                            "Each participant records their own permissions. These settings are stored for the hosted session; this alpha does not transmit microphone or camera media.",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    if (voiceSession == null) {
                        item {
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        busy = true; error = null
                                        try {
                                            voiceSession = api.createVoiceSession(selectedProjectId)
                                            refreshRoom()
                                            voiceConsentStatus = "Voice session created. Review each permission and save your consent."
                                        } catch (e: Exception) {
                                            error = e.message?.take(240) ?: "Could not create voice session."
                                        } finally { busy = false }
                                    }
                                },
                                enabled = !busy && currentParticipant != null,
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Create hosted voice session") }
                        }
                    } else {
                        item {
                            Text("Session ID: ${voiceSession?.id}", style = MaterialTheme.typography.labelSmall)
                        }
                        if (!voiceConsentLoaded) {
                            item {
                                Text(
                                    if (voiceConsentStatus.startsWith("Could not load your saved consent"))
                                        voiceConsentStatus
                                    else "Loading your saved consent…",
                                    style = MaterialTheme.typography.labelSmall
                                )
                            }
                            if (voiceConsentStatus.startsWith("Could not load your saved consent")) {
                                item {
                                    OutlinedButton(
                                        onClick = { voiceConsentLoadAttempt += 1 },
                                        enabled = !busy
                                    ) { Text("Retry loading consent") }
                                }
                            }
                        }
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Transcription", modifier = Modifier.weight(1f))
                                Switch(checked = voiceTranscription, onCheckedChange = { voiceTranscription = it }, enabled = !busy && voiceConsentLoaded)
                            }
                        }
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Automatic translation", modifier = Modifier.weight(1f))
                                Switch(checked = voiceTranslation, onCheckedChange = { voiceTranslation = it }, enabled = !busy && voiceConsentLoaded)
                            }
                        }
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Speech synthesis", modifier = Modifier.weight(1f))
                                Switch(checked = voiceSynthesis, onCheckedChange = {
                                    voiceSynthesis = it
                                    if (!it) voiceDubbing = false
                                }, enabled = !busy && voiceConsentLoaded)
                            }
                        }
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Voice-preserving translated dubbing", modifier = Modifier.weight(1f))
                                Switch(
                                    checked = voiceDubbing,
                                    onCheckedChange = { voiceDubbing = it },
                                    enabled = !busy && voiceConsentLoaded && voiceSynthesis
                                )
                            }
                        }
                        item {
                            Button(
                                onClick = {
                                    val participant = currentParticipant ?: return@Button
                                    scope.launch {
                                        busy = true; error = null
                                        try {
                                            api.updateVoiceConsent(
                                                voiceSession!!.id,
                                                participant.id,
                                                voiceTranscription,
                                                voiceTranslation,
                                                voiceSynthesis,
                                                voiceDubbing
                                            )
                                            voiceConsentStatus = "Your consent choices were saved for this session."
                                        } catch (e: Exception) {
                                            error = e.message?.take(240) ?: "Could not save voice consent."
                                        } finally { busy = false }
                                    }
                                },
                                enabled = !busy && currentParticipant != null && voiceConsentLoaded,
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Save my voice consent") }
                        }
                    }
                    if (voiceConsentStatus.isNotBlank()) {
                        item {
                            Text(voiceConsentStatus, style = MaterialTheme.typography.bodySmall)
                        }
                    }

                    item {
                        Button(
                            onClick = {
                                val participant = currentParticipant
                                if (participant == null) {
                                    error = "Your participant identity is not ready. Refresh the hosted room."
                                    return@Button
                                }
                                val text = roomDraft.trim()
                                scope.launch {
                                    busy = true; error = null
                                    try {
                                        api.postMessage(selectedProjectId, participant.id, text)
                                        roomDraft = ""
                                        refreshRoom()
                                        status = "Message added to the shared room."
                                    } catch (e: Exception) {
                                        error = e.message?.take(240) ?: "Could not send the room message."
                                    } finally { busy = false }
                                }
                            },
                            enabled = !busy && roomDraft.isNotBlank() && currentParticipant != null,
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Send message") }
                    }
                }

                item {
                    OutlinedTextField(value = inviteeSubject, onValueChange = { inviteeSubject = it.take(64) }, modifier = Modifier.fillMaxWidth(), label = { Text("Invitee Core Nexus account ID (36-character ID)") }, singleLine = true)
                }
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(selected = inviteRole == "contributor", onClick = { inviteRole = "contributor" }, label = { Text("Contributor") })
                        FilterChip(selected = inviteRole == "observer", onClick = { inviteRole = "observer" }, label = { Text("Observer") })
                    }
                }
                item {
                    Button(onClick = {
                        scope.launch {
                            val project = projects.firstOrNull { it.id == inviteProjectId }
                            if (project == null) { error = "Choose a project before inviting someone."; return@launch }
                            busy = true; error = null
                            try {
                                api.createInvitation(project.id, inviteeSubject, inviteRole)
                                inviteeSubject = ""; status = "Invitation created for the selected project."
                            } catch (e: Exception) { error = e.message?.take(240) ?: "Could not create invitation." }
                            finally { busy = false }
                        }
                    }, enabled = !busy && projects.isNotEmpty() && inviteProjectId.isNotBlank() && inviteeSubject.length == 36, modifier = Modifier.fillMaxWidth()) {
                        Text("Invite to selected project")
                    }
                }
            }
        }

        if (busy) {
            item {
                CircularProgressIndicator()
            }
        }
        error?.let {
            item {
                Text(it, color = MaterialTheme.colorScheme.error)
            }
        }
        status?.let {
            item {
                Text(it, color = MaterialTheme.colorScheme.primary)
            }
        }
        item {
            Spacer(Modifier.height(12.dp))
        }
    }
}
