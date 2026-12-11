package com.corenexus.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.github.jan.supabase.auth.SessionManager
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores Supabase access/refresh sessions encrypted with an app-specific Android Keystore key.
 * Session tokens are never written as plaintext preferences or logged.
 */
class AndroidEncryptedSessionManager(context: Context) : SessionManager {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    override suspend fun saveSession(session: UserSession) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val encrypted = cipher.doFinal(json.encodeToString(session).toByteArray(Charsets.UTF_8))
        val packed = cipher.iv + encrypted
        check(prefs.edit().putString(SESSION_KEY, Base64.encodeToString(packed, Base64.NO_WRAP)).commit()) {
            "Could not persist the encrypted sign-in session"
        }
    }

    override suspend fun loadSession(): UserSession? {
        val packedValue = prefs.getString(SESSION_KEY, null) ?: return null
        return try {
            val packed = Base64.decode(packedValue, Base64.NO_WRAP)
            require(packed.size > GCM_IV_BYTES) { "Invalid encrypted session" }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                key(),
                GCMParameterSpec(GCM_TAG_BITS, packed.copyOfRange(0, GCM_IV_BYTES))
            )
            val plaintext = String(
                cipher.doFinal(packed.copyOfRange(GCM_IV_BYTES, packed.size)),
                Charsets.UTF_8
            )
            json.decodeFromString<UserSession>(plaintext)
        } catch (_: Exception) {
            null
        }
    }

    override suspend fun deleteSession() {
        check(prefs.edit().remove(SESSION_KEY).commit()) { "Could not clear the encrypted sign-in session" }
    }

    private companion object {
        const val PREFS = "core_nexus_auth_session_v1"
        const val SESSION_KEY = "encrypted_session"
        const val KEY_ALIAS = "core_nexus_auth_v1"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
    }
}
