package com.corenexus.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.data.HostedApiClient
import com.corenexus.mobile.data.HostedAuthRepository
import com.corenexus.mobile.data.HostedInvitation
import com.corenexus.mobile.data.HostedProject
import com.corenexus.mobile.data.HostedSupabase
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.status.SessionStatus
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch

@Composable
fun HostedCollaborationScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val supabaseConfigured = HostedSupabase.isConfigured()
    val apiConfigured = HostedApiClient.isConfigured()
    val auth = remember(context, supabaseConfigured) {
        if (supabaseConfigured) runCatching { HostedAuthRepository(context) }.getOrNull() else null
    }
    val api = remember(auth, apiConfigured) {
        if (auth != null && apiConfigured) HostedApiClient(auth.client) else null
    }

    var authStatus by remember(auth) {
        mutableStateOf<SessionStatus>(
            if (auth == null) SessionStatus.NotAuthenticated() else SessionStatus.Initializing
        )
    }
    LaunchedEffect(auth) {
        if (auth == null) {
            authStatus = SessionStatus.NotAuthenticated()
        } else {
            auth.client.auth.sessionStatus.collect { authStatus = it }
        }
    }

    val signedIn = authStatus is SessionStatus.Authenticated
    val signedInEmail = (authStatus as? SessionStatus.Authenticated)?.session?.user?.email.orEmpty()
    var email by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var displayName by rememberSaveable { mutableStateOf("") }
    var codeRequested by rememberSaveable { mutableStateOf(false) }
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

    suspend fun refreshData() {
        val client = api ?: return
        busy = true
        try {
            projects.clear()
            projects.addAll(client.listProjects())
            invitations.clear()
            invitations.addAll(client.listPendingInvitations())
            error = null
        } catch (e: Exception) {
            error = e.message?.take(240) ?: "Could not refresh hosted collaboration."
        } finally {
            busy = false
        }
    }

    LaunchedEffect(signedIn, api) {
        if (signedIn && api != null) refreshData()
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("HOSTED COLLABORATION", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        Text("Shared projects across owners and personal agents", style = MaterialTheme.typography.headlineSmall)
        Text("Each invitation requires the recipient to sign in and accept. Agent access remains owner-approved and project-scoped.")

        if (!supabaseConfigured || auth == null) {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Supabase is not configured", style = MaterialTheme.typography.titleMedium)
                    Text("Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY through Gradle properties or environment variables. No service-role key belongs in the Android app.")
                }
            }
        } else if (!signedIn) {
            OutlinedTextField(
                value = email, onValueChange = { email = it.take(254) },
                modifier = Modifier.fillMaxWidth(), label = { Text("Email address") }, singleLine = true
            )
            Button(
                onClick = {
                    scope.launch {
                        busy = true; error = null; status = null
                        try {
                            auth.requestEmailCode(email)
                            codeRequested = true
                            status = "A sign-in code was requested. Check your email."
                        } catch (e: Exception) {
                            error = e.message?.take(240) ?: "Could not send the sign-in code."
                        } finally { busy = false }
                    }
                },
                enabled = !busy && email.contains("@") && email.length <= 254,
                modifier = Modifier.fillMaxWidth()
            ) { Text("Send email sign-in code") }
            if (codeRequested) {
                OutlinedTextField(
                    value = code, onValueChange = { code = it.filter(Char::isDigit).take(12) },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Email verification code") }, singleLine = true
                )
                Button(
                    onClick = {
                        scope.launch {
                            busy = true; error = null; status = null
                            try {
                                auth.verifyEmailCode(email, code)
                                status = "Signed in. Loading your projects…"
                            } catch (e: Exception) {
                                error = e.message?.take(240) ?: "The verification code was not accepted."
                            } finally { busy = false }
                        }
                    },
                    enabled = !busy && code.length in 6..12,
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Verify and sign in") }
            }
        } else {
            Text("Signed in as $signedInEmail", style = MaterialTheme.typography.titleMedium)
            if (!apiConfigured || api == null) {
                Text("Supabase Auth is configured, but NEXUS_API_BASE_URL is not. Deploy the Vercel API and set its HTTPS origin to enable projects and invitations.")
                OutlinedButton(onClick = {
                    scope.launch {
                        busy = true
                        try { auth.signOut(); codeRequested = false; code = ""; status = "Signed out." }
                        catch (e: Exception) { error = e.message?.take(240) ?: "Sign-out failed." }
                        finally { busy = false }
                    }
                }, enabled = !busy) { Text("Sign out") }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { scope.launch { refreshData() } }, enabled = !busy) { Text("Refresh") }
                    OutlinedButton(onClick = {
                        scope.launch {
                            busy = true
                            try { auth.signOut(); projects.clear(); invitations.clear(); codeRequested = false; code = ""; status = "Signed out." }
                            catch (e: Exception) { error = e.message?.take(240) ?: "Sign-out failed." }
                            finally { busy = false }
                        }
                    }, enabled = !busy) { Text("Sign out") }
                }
                OutlinedTextField(
                    value = displayName.ifBlank { signedInEmail.substringBefore("@") },
                    onValueChange = { displayName = it.take(120) },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Display name for accepted invitations") }, singleLine = true
                )
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Create a shared project", style = MaterialTheme.typography.titleMedium)
                        OutlinedTextField(value = projectName, onValueChange = { projectName = it.take(120) }, modifier = Modifier.fillMaxWidth(), label = { Text("Project name") }, singleLine = true)
                        Button(onClick = {
                            scope.launch {
                                busy = true; error = null
                                try {
                                    val created = api.createProject(projectName)
                                    projects.add(0, created); projectName = ""; status = "Project created."
                                } catch (e: Exception) { error = e.message?.take(240) ?: "Could not create project." }
                                finally { busy = false }
                            }
                        }, enabled = !busy && projectName.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Create project") }
                    }
                }
                if (invitations.isNotEmpty()) {
                    Text("Pending invitations", style = MaterialTheme.typography.titleMedium)
                    invitations.forEach { invitation ->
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
                    Text("Your projects", style = MaterialTheme.typography.titleMedium)
                    projects.forEach { project ->
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(project.name, style = MaterialTheme.typography.titleMedium)
                                if (project.description.isNotBlank()) Text(project.description)
                                Text("Project ID: ${project.id}", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                } else if (!busy) {
                    Text("No hosted projects yet. Create one or accept an invitation.")
                }
                OutlinedTextField(value = inviteeSubject, onValueChange = { inviteeSubject = it.take(64) }, modifier = Modifier.fillMaxWidth(), label = { Text("Invitee Supabase user ID") }, singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(selected = inviteRole == "contributor", onClick = { inviteRole = "contributor" }, label = { Text("Contributor") })
                    FilterChip(selected = inviteRole == "observer", onClick = { inviteRole = "observer" }, label = { Text("Observer") })
                }
                Button(onClick = {
                    scope.launch {
                        val project = projects.firstOrNull()
                        if (project == null) { error = "Create or join a project before inviting someone."; return@launch }
                        busy = true; error = null
                        try {
                            api.createInvitation(project.id, inviteeSubject, inviteRole)
                            inviteeSubject = ""; status = "Invitation created for the selected project."
                        } catch (e: Exception) { error = e.message?.take(240) ?: "Could not create invitation." }
                        finally { busy = false }
                    }
                }, enabled = !busy && projects.isNotEmpty() && inviteeSubject.length == 36, modifier = Modifier.fillMaxWidth()) {
                    Text("Invite to first project")
                }
            }
        }

        if (busy) CircularProgressIndicator()
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        status?.let { Text(it, color = MaterialTheme.colorScheme.primary) }
        Spacer(Modifier.height(12.dp))
    }
}
