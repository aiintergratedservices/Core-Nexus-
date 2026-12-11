package com.corenexus.mobile.data

/** A provider the user can configure, with the SecretVault slot that holds its key. */
data class ConfiguredProvider(
    val displayName: String,
    val keyId: String,
    val provider: AiProvider
)

/** Single source of truth for provider ids, models, and key slots. No keys live here. */
object ProviderRegistry {
    const val OPENAI_KEY_ID = "openai_api_key_v1"
    const val ANTHROPIC_KEY_ID = "anthropic_api_key_v1"
    const val GEMINI_KEY_ID = "gemini_api_key_v1"

    const val OPENAI_BASE_URL = "https://api.openai.com/v1"
    const val OPENAI_MODEL = "gpt-4o-mini"
    const val ANTHROPIC_MODEL = "claude-haiku-5-5"
    const val GEMINI_MODEL = "gemini-2.5-flash"

    val providers: List<ConfiguredProvider> by lazy {
        listOf(
            ConfiguredProvider("OpenAI", OPENAI_KEY_ID, ProviderClient(OPENAI_BASE_URL, OPENAI_MODEL)),
            ConfiguredProvider("Anthropic Claude", ANTHROPIC_KEY_ID, AnthropicClient(ANTHROPIC_MODEL)),
            ConfiguredProvider("Google Gemini", GEMINI_KEY_ID, GeminiClient(GEMINI_MODEL))
        )
    }
}
