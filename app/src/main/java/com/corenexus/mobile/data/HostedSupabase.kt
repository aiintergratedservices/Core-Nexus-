package com.corenexus.mobile.data

import android.content.Context
import com.corenexus.mobile.BuildConfig
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.OtpType
import io.github.jan.supabase.auth.providers.builtin.OTP
import io.github.jan.supabase.realtime.Realtime
import io.github.jan.supabase.createSupabaseClient

object HostedSupabase {
    @Volatile private var instance: SupabaseClient? = null

    fun isConfigured(): Boolean =
        BuildConfig.SUPABASE_URL.startsWith("https://") &&
            BuildConfig.SUPABASE_PUBLISHABLE_KEY.isNotBlank()

    fun client(context: Context): SupabaseClient {
        check(isConfigured()) { "Supabase URL and publishable key are not configured." }
        instance?.let { return it }
        return synchronized(this) {
            instance ?: createSupabaseClient(
                supabaseUrl = BuildConfig.SUPABASE_URL.trimEnd('/'),
                supabaseKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY
            ) {
                install(Auth) {
                    sessionManager = AndroidEncryptedSessionManager(context.applicationContext)
                    autoLoadFromStorage = true
                    autoSaveToStorage = true
                    alwaysAutoRefresh = true
                }
                install(Realtime)
            }.also { instance = it }
        }
    }
}

class HostedAuthRepository(context: Context) {
    val client: SupabaseClient = HostedSupabase.client(context)

    suspend fun requestEmailCode(email: String) {
        require(email.isNotBlank() && email.length <= 254) { "Enter a valid email address." }
        client.auth.signInWith(OTP) {
            this.email = email.trim()
            createUser = true
        }
    }

    suspend fun verifyEmailCode(email: String, code: String) {
        require(email.isNotBlank() && code.length in 6..12) { "Enter the email address and verification code." }
        client.auth.verifyEmailOtp(OtpType.Email.EMAIL, email.trim(), code.trim())
    }

    suspend fun signOut() {
        client.auth.signOut()
    }
}
