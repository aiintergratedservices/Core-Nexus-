package com.corenexus.mobile.data

import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.json.JSONObject

class ProviderAdaptersTest {
    private val key = "test-provider-secret"
    private val request = ProviderRequest(key, "Return a short test response.", 96)

    @Test
    fun openAiAdapterUsesBearerHeaderAndParsesReply() = runTest {
        var endpoint = ""
        var headers = emptyMap<String, String>()
        var payload = ""
        val client = ProviderClient(
            baseUrl = "https://api.example.test/v1",
            modelId = "test-model",
            dispatcher = UnconfinedTestDispatcher(testScheduler),
            transport = { url, sentHeaders, body ->
                endpoint = url
                headers = sentHeaders
                payload = body.toString(Charsets.UTF_8)
                """{"choices":[{"message":{"content":"OpenAI-compatible reply"}}]}"""
            }
        )

        val result = client.complete(request)

        assertTrue(result is ProviderResult.Success)
        assertEquals("OpenAI-compatible reply", (result as ProviderResult.Success).text)
        assertEquals("https://api.example.test/v1/chat/completions", endpoint)
        assertEquals("Bearer $key", headers["Authorization"])
        assertFalse(endpoint.contains(key))
        assertEquals("test-model", JSONObject(payload).getString("model"))
    }

    @Test
    fun anthropicAdapterUsesDedicatedHeadersAndConcatenatesTextBlocks() = runTest {
        var endpoint = ""
        var headers = emptyMap<String, String>()
        val client = AnthropicClient(
            modelId = "test-claude-model",
            dispatcher = UnconfinedTestDispatcher(testScheduler),
            transport = { url, sentHeaders, _ ->
                endpoint = url
                headers = sentHeaders
                """{"content":[{"type":"text","text":"Hello "},{"type":"tool_use","id":"x"},{"type":"text","text":"from Claude"}]}"""
            }
        )

        val result = client.complete(request)

        assertTrue(result is ProviderResult.Success)
        assertEquals("Hello from Claude", (result as ProviderResult.Success).text)
        assertEquals(AnthropicClient.ENDPOINT, endpoint)
        assertEquals(key, headers["x-api-key"])
        assertEquals(AnthropicClient.ANTHROPIC_VERSION, headers["anthropic-version"])
        assertFalse(endpoint.contains(key))
    }

    @Test
    fun geminiAdapterKeepsKeyOutOfUrlAndParsesTextParts() = runTest {
        var endpoint = ""
        var headers = emptyMap<String, String>()
        val client = GeminiClient(
            modelId = "test-gemini-model",
            dispatcher = UnconfinedTestDispatcher(testScheduler),
            transport = { url, sentHeaders, _ ->
                endpoint = url
                headers = sentHeaders
                """{"candidates":[{"content":{"parts":[{"text":"Gemini "},{"text":"reply"}]}}]}"""
            }
        )

        val result = client.complete(request)

        assertTrue(result is ProviderResult.Success)
        assertEquals("Gemini reply", (result as ProviderResult.Success).text)
        assertEquals("${GeminiClient.BASE_URL}/models/test-gemini-model:generateContent", endpoint)
        assertEquals(key, headers["x-goog-api-key"])
        assertFalse(endpoint.contains(key))
    }

    @Test
    fun insecureOpenAiEndpointReturnsTypedErrorWithoutCallingTransport() = runTest {
        var called = false
        val client = ProviderClient(
            baseUrl = "http://example.test/v1",
            modelId = "test-model",
            dispatcher = UnconfinedTestDispatcher(testScheduler),
            transport = { _, _, _ -> called = true; "{}" }
        )

        val result = client.complete(request)

        assertTrue(result is ProviderResult.Error)
        assertEquals(ErrorCode.INSECURE_ENDPOINT, (result as ProviderResult.Error).code)
        assertFalse(called)
    }

    @Test
    fun transportErrorsRedactTheActiveProviderKey() = runTest {
        val client = ProviderClient(
            baseUrl = "https://api.example.test/v1",
            modelId = "test-model",
            dispatcher = UnconfinedTestDispatcher(testScheduler),
            transport = { _, _, _ -> throw IllegalStateException("request failed with $key") }
        )

        val result = client.complete(request)

        assertTrue(result is ProviderResult.Error)
        assertFalse((result as ProviderResult.Error).message.contains(key))
        assertTrue(result.message.contains("[REDACTED]"))
    }

    @Test
    fun requestDebugStringNeverContainsProviderKey() {
        assertFalse(request.toString().contains(key))
        assertTrue(request.toString().contains("[REDACTED]"))
    }

    @Test
    fun providerRegistryExposesUniqueSecureSlotsForImplementedAdapters() {
        val providers = ProviderRegistry.providers
        assertEquals(setOf("openai", "anthropic", "gemini"), providers.map { it.provider.providerId }.toSet())
        assertEquals(providers.size, providers.map { it.keyId }.toSet().size)
        assertTrue(providers.all { it.keyId.isNotBlank() })
    }

}
