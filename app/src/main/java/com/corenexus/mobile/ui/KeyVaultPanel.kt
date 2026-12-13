package com.corenexus.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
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
import androidx.compose.ui.unit.dp
import com.corenexus.mobile.data.ProviderRegistry
import com.corenexus.mobile.data.SecretVault

/**
 * Optional direct-provider fallback credential manager.
 * Prefer an owner-controlled personal gateway when available so users do not duplicate keys.
 * Lives under Settings; the Room screen points here as "Settings > Key Vault".
 */
@Composable
fun KeyVaultPanel() {
    val context = LocalContext.current
    val vault = remember(context) { SecretVault(context) }

    Column(
        Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("Optional direct-provider keys", style = MaterialTheme.typography.titleMedium)
        Text(
            "Keys are encrypted with Android Keystore and stay on this device. They are used only when you explicitly choose a direct provider in Collective. Prefer a connected personal gateway whenever possible.",
            style = MaterialTheme.typography.bodySmall
        )

        ProviderRegistry.providers.forEach { configured ->
            var draft by remember(configured.keyId) { mutableStateOf("") }
            var status by remember(configured.keyId) {
                mutableStateOf(
                    if (vault.get(configured.keyId).isNullOrBlank()) "Not saved on this device"
                    else "Saved encrypted on this device"
                )
            }

            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(configured.displayName, style = MaterialTheme.typography.titleSmall)
                    Text(status, style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(
                        value = draft,
                        onValueChange = { draft = it.take(512) },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("${configured.displayName} API key") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation()
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                vault.put(configured.keyId, draft.trim())
                                draft = ""
                                status = if (vault.get(configured.keyId).isNullOrBlank())
                                    "Not saved on this device"
                                else "Saved encrypted on this device"
                            },
                            enabled = draft.isNotBlank(),
                            modifier = Modifier.weight(1f)
                        ) { Text("Save key") }
                        OutlinedButton(
                            onClick = {
                                vault.remove(configured.keyId)
                                draft = ""
                                status = "Not saved on this device"
                            },
                            modifier = Modifier.weight(1f)
                        ) { Text("Remove") }
                    }
                }
            }
        }
    }
}
