package com.corenexus.mobile.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import com.corenexus.mobile.data.ProviderRegistry
import com.corenexus.mobile.data.SecretVault

/**
 * Saves a provider key into the Android Keystore vault.
 * The key is never shown again and is not sent anywhere from this screen.
 */
@Composable
fun KeyVaultPanel() {
    val context = LocalContext.current
    val vault = remember(context) { SecretVault(context) }
    var draft by remember { mutableStateOf("") }
    var status by remember {
        mutableStateOf(
            if (vault.get(ProviderRegistry.OPENAI_KEY_ID).isNullOrBlank()) "OpenAI key: not saved"
            else "OpenAI key: saved on this device"
        )
    }
    Column(Modifier.fillMaxWidth()) {
        Text("Provider key", style = MaterialTheme.typography.titleMedium)
        Text(
            "Optional direct-provider fallback. Encrypted with Android Keystore. Used only when you explicitly choose OpenAI in Collective. Prefer a connected personal gateway to avoid duplicate keys.",
            style = MaterialTheme.typography.bodySmall
        )
        Text(status, style = MaterialTheme.typography.bodyMedium)
        OutlinedTextField(
            value = draft,
            onValueChange = { draft = it.take(256) },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("OpenAI API key") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation()
        )
        Button(
            onClick = {
                vault.put(ProviderRegistry.OPENAI_KEY_ID, draft.trim())
                draft = ""
                status = if (vault.get(ProviderRegistry.OPENAI_KEY_ID).isNullOrBlank()) "OpenAI key: not saved"
                else "OpenAI key: saved on this device"
            },
            enabled = draft.isNotBlank(),
            modifier = Modifier.fillMaxWidth()
        ) { Text("Save key on this device") }
        OutlinedButton(
            onClick = {
                vault.remove(ProviderRegistry.OPENAI_KEY_ID)
                draft = ""
                status = "OpenAI key: not saved"
            },
            modifier = Modifier.fillMaxWidth()
        ) { Text("Remove saved key") }
    }
}
