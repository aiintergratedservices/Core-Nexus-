package com.corenexus.mobile.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Core Nexus auth, Supabase-free. Live since the PR #71 cutover
 * (2026-12-14): production API on Neon Postgres, Argon2id passwords.
 *
 * What changes vs the old repository:
 *   * No Supabase client, no auth-kt, no OTP. Sign-in is email + password
 *     against the /api/v1/auth endpoints on the Core Nexus API itself.
 *   * Sessions are Core Nexus JWTs: a 15-minute access token plus a
 *     30-day rotating refresh token. Tokens live in the same Keystore
 *     AES-GCM encrypted store the old session manager used (new prefs
 *     name, same pattern — tokens are never plaintext preferences/logs).
 *   * Recovery codes are returned once at signup/migration and must be
 *     shown to the user; they are the $0 way back in without email.
 *   * HostedApiClient must call [currentAccessToken] instead of
 *     supabase.auth.currentAccessTokenOrNull(), and on a 401 it calls
 *     [refreshNow] once and retries. See AUTH-REPLACEMENT.md.
 *
 * Nothing here sends an email. Signup, sign-in and recovery-code reset
 * are all zero-email by construction.
 */

data class CnxSession(
    val accountId: String,
    val plan: String,
    val accessToken: String,
    val refreshToken: String,
    val refreshExpiresAt: String,
)

class CnxAuthException(val status: Int, message: String) : Exception(message)

private class CnxEncryptedTokenStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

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

    fun save(session: CnxSession) {
        val json = JSONObject()
            .put("accountId", session.accountId)
            .put("plan", session.plan)
            .put("accessToken", session.accessToken)
            .put("refreshToken", session.refreshToken)
            .put("refreshExpiresAt", session.refreshExpiresAt)
            .toString()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val packed = cipher.iv + cipher.doFinal(json.toByteArray(Charsets.UTF_8))
        check(prefs.edit().putString(SESSION_KEY, Base64.encodeToString(packed, Base64.NO_WRAP)).commit()) {
            "Could not persist the encrypted sign-in session"
        }
    }

    fun load(): CnxSession? {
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
            val json = JSONObject(String(cipher.doFinal(packed.copyOfRange(GCM_IV_BYTES, packed.size)), Charsets.UTF_8))
            CnxSession(
                accountId = json.getString("accountId"),
                plan = json.getString("plan"),
                accessToken = json.getString("accessToken"),
                refreshToken = json.getString("refreshToken"),
                refreshExpiresAt = json.getString("refreshExpiresAt"),
            )
        } catch (_: Exception) {
            null
        }
    }

    fun delete() {
        check(prefs.edit().remove(SESSION_KEY).commit()) { "Could not clear the encrypted sign-in session" }
    }

    private companion object {
        const val PREFS = "core_nexus_tokens_v1"
        const val SESSION_KEY = "encrypted_tokens"
        const val KEY_ALIAS = "core_nexus_tokens_v1"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
    }
}

fun isValidAuthEmail(email: String): Boolean =
    email.length in 3..254 && Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$").matches(email.trim())

fun isValidAuthPassword(password: String): Boolean =
    password.length in 10..128 && password.trim() == password

class CnxAuthRepository(context: Context, private val baseUrl: String) {
    private val store = CnxEncryptedTokenStore(context)
    private val refreshMutex = Mutex()

    @Volatile
    private var cachedSession: CnxSession? = null

    fun loadSession(): CnxSession? {
        if (cachedSession == null) cachedSession = store.load()
        return cachedSession
    }

    fun isSignedIn(): Boolean = loadSession() != null

    /** A valid access token, refreshing once if it is expired. Null when signed out. */
    suspend fun currentAccessToken(): String? {
        val session = loadSession() ?: return null
        if (!isAccessTokenExpired(session.accessToken)) return session.accessToken
        return refreshMutex.withLock {
            // Another caller may have refreshed while we waited.
            val latest = loadSession()
            if (latest != null && latest.accessToken != session.accessToken &&
                !isAccessTokenExpired(latest.accessToken)
            ) return latest.accessToken
            refreshNow()
        }
    }

    /** Force a refresh. Returns the new access token, or null when the session is dead. */
    suspend fun refreshNow(): String? {
        val session = loadSession() ?: return null
        return try {
            val response = post(
                "/auth/refresh",
                JSONObject().put("refreshToken", session.refreshToken),
                bearer = null,
            )
            val next = parseSession(response, session)
            persist(next)
            next.accessToken
        } catch (_: Exception) {
            signOutLocal()
            null
        }
    }

    /**
     * Sign up with email + password. Returns the recovery codes the server
     * issued — the caller MUST display them before anything else, because
     * they are shown exactly once.
     */
    suspend fun signUp(email: String, password: String): List<String> {
        require(isValidAuthEmail(email)) { "Enter a valid email address." }
        require(isValidAuthPassword(password)) { "Use a password of at least 10 characters." }
        val response = post(
            "/auth/signup",
            JSONObject().put("email", email.trim()).put("password", password),
            bearer = null,
        )
        val session = parseSession(response, null)
        persist(session)
        val codes = response.optJSONArray("recoveryCodes") ?: return emptyList()
        return List(codes.length()) { codes.getString(it) }
    }

    suspend fun signIn(email: String, password: String) {
        require(isValidAuthEmail(email)) { "Enter a valid email address." }
        require(password.isNotBlank()) { "Enter your password." }
        val response = post(
            "/auth/signin",
            JSONObject().put("email", email.trim()).put("password", password),
            bearer = null,
        )
        persist(parseSession(response, null))
    }

    /** Reset with a recovery code. No email is involved. */
    suspend fun recoverWithCode(email: String, recoveryCode: String, newPassword: String) {
        require(isValidAuthEmail(email)) { "Enter a valid email address." }
        require(isValidAuthPassword(newPassword)) { "Use a password of at least 10 characters." }
        val response = post(
            "/auth/recover",
            JSONObject()
                .put("email", email.trim())
                .put("recoveryCode", recoveryCode.trim())
                .put("newPassword", newPassword),
            bearer = null,
        )
        persist(parseSession(response, null))
    }

    suspend fun requestPasswordReset(email: String): Boolean {
        require(isValidAuthEmail(email)) { "Enter a valid email address." }
        val response = post(
            "/auth/request-reset",
            JSONObject().put("email", email.trim()),
            bearer = null,
        )
        // False means email reset is not set up on this server; the user
        // must use a recovery code instead.
        return response.optBoolean("emailResetAvailable", false)
    }

    suspend fun resetPassword(token: String, newPassword: String) {
        require(isValidAuthPassword(newPassword)) { "Use a password of at least 10 characters." }
        post(
            "/auth/reset",
            JSONObject().put("token", token).put("newPassword", newPassword),
            bearer = null,
        )
    }

    suspend fun changePassword(currentPassword: String, newPassword: String) {
        require(isValidAuthPassword(newPassword)) { "Use a password of at least 10 characters." }
        val accessToken = currentAccessToken()
            ?: throw CnxAuthException(401, "Sign in before changing your password.")
        post(
            "/auth/change-password",
            JSONObject().put("currentPassword", currentPassword).put("newPassword", newPassword),
            bearer = accessToken,
        )
        // The server revokes every session on a password change.
        signOutLocal()
    }

    /**
     * One-time Supabase cutover. Only works while the server has
     * ALLOW_SUPABASE_MIGRATION=true. Returns the recovery codes.
     */
    suspend fun migrateFromSupabase(supabaseJwt: String, newPassword: String): List<String> {
        require(isValidAuthPassword(newPassword)) { "Use a password of at least 10 characters." }
        val response = post(
            "/auth/migrate",
            JSONObject().put("supabaseJwt", supabaseJwt).put("newPassword", newPassword),
            bearer = null,
        )
        persist(parseSession(response, null))
        val codes = response.optJSONArray("recoveryCodes") ?: return emptyList()
        return List(codes.length()) { codes.getString(it) }
    }

    suspend fun signOut() {
        val session = loadSession()
        if (session != null) {
            runCatching {
                post(
                    "/auth/signout",
                    JSONObject().put("refreshToken", session.refreshToken),
                    bearer = session.accessToken,
                )
            }
        }
        signOutLocal()
    }

    private fun signOutLocal() {
        cachedSession = null
        runCatching { store.delete() }
    }

    private fun persist(session: CnxSession) {
        cachedSession = session
        store.save(session)
    }

    private fun parseSession(response: JSONObject, previous: CnxSession?): CnxSession {
        val account = response.getJSONObject("account")
        return CnxSession(
            accountId = account.getString("id"),
            plan = account.optString("plan", previous?.plan ?: "free"),
            accessToken = response.getString("accessToken"),
            refreshToken = response.getString("refreshToken"),
            refreshExpiresAt = response.getString("refreshExpiresAt"),
        )
    }

    private fun isAccessTokenExpired(accessToken: String): Boolean {
        return try {
            val parts = accessToken.split(".")
            if (parts.size != 3) return true
            val payload = JSONObject(
                String(Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8)
            )
            val expSeconds = payload.optLong("exp", 0)
            if (expSeconds == 0L) return true
            // Refresh 60 seconds early so a token never dies mid-request.
            expSeconds * 1000L < System.currentTimeMillis() + 60_000L
        } catch (_: Exception) {
            true
        }
    }

    private suspend fun post(path: String, body: JSONObject, bearer: String?): JSONObject =
        withContext(Dispatchers.IO) {
            require(baseUrl.startsWith("https://")) { "Set NEXUS_API_BASE_URL to the deployed HTTPS API origin." }
            val connection = URL(baseUrl.trimEnd('/') + "/api/v1" + path).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "POST"
                connection.connectTimeout = 10_000
                connection.readTimeout = 20_000
                connection.doOutput = true
                connection.setRequestProperty("Accept", "application/json")
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                if (bearer != null) connection.setRequestProperty("Authorization", "Bearer $bearer")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                val json = if (text.isBlank()) JSONObject() else runCatching { JSONObject(text) }.getOrElse { JSONObject() }
                if (status !in 200..299) {
                    val message = json.optJSONObject("error")?.optString("message")
                        ?.takeIf { it.isNotBlank() } ?: "Sign-in request failed ($status)."
                    throw CnxAuthException(status, message.take(240))
                }
                json
            } finally {
                connection.disconnect()
            }
        }
}
