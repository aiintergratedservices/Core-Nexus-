package com.corenexus.mobile.data

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Gemini REST (v1beta generateContent) adapter. Key travels only in x-goog-api-key, never the URL. */
class GeminiClient(
    override val modelId: String,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val transport: HttpTransport = ProviderHttpGuard.defaultTransport
) : AiProvider {

    override val providerId: String = PROVIDER_ID

    override suspend fun complete(request: ProviderRequest): ProviderResult =
        ProviderHttpGuard.executeGuarded(providerId, modelId, request, dispatcher) {
            val endpoint = buildEndpoint(modelId)
            ProviderHttpGuard.validateRequest(endpoint, request)
            val payload = buildRequestBody(request).toString().toByteArray(Charsets.UTF_8)
            parseResponse(transport(endpoint, mapOf("x-goog-api-key" to request.apiKey), payload))
        }

    companion object {
        const val PROVIDER_ID = "gemini"
        const val BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
        private val MODEL_ID_PATTERN = Regex("^[A-Za-z0-9._-]{1,64}$")

        fun buildEndpoint(modelId: String): String {
            if (!MODEL_ID_PATTERN.matches(modelId)) {
                throw ProviderException("Invalid Gemini model id", ErrorCode.INVALID_REQUEST)
            }
            return "$BASE_URL/models/$modelId:generateContent"
        }

        fun buildRequestBody(request: ProviderRequest): JSONObject {
            val content = JSONObject().put(
                "parts",
                JSONArray().put(JSONObject().put("text", request.prompt))
            )
            return JSONObject()
                .put("contents", JSONArray().put(content))
                .put("generationConfig", JSONObject().put("maxOutputTokens", request.maxTokens))
        }

        fun parseResponse(rawJson: String): String {
            val root = try {
                JSONObject(rawJson)
            } catch (e: JSONException) {
                throw ProviderException("Malformed JSON response", ErrorCode.PARSE_ERROR)
            }
            val feedback = root.optJSONObject("promptFeedback")
            val blockReason = feedback?.optString("blockReason", "").orEmpty()
            if (blockReason.isNotBlank()) {
                throw ProviderException("Prompt blocked: $blockReason", ErrorCode.BLOCKED_CONTENT)
            }
            val candidates = root.optJSONArray("candidates")
            if (candidates == null || candidates.length() == 0) {
                throw ProviderException("No candidates returned", ErrorCode.EMPTY_RESPONSE)
            }
            val content = candidates.optJSONObject(0)?.optJSONObject("content")
                ?: throw ProviderException("Missing candidate content", ErrorCode.EMPTY_RESPONSE)
            val parts = content.optJSONArray("parts")
                ?: throw ProviderException("Missing content parts", ErrorCode.EMPTY_RESPONSE)
            val reply = StringBuilder()
            for (i in 0 until parts.length()) {
                val part = parts.optJSONObject(i) ?: continue
                if (part.has("text")) reply.append(part.optString("text", ""))
            }
            return reply.toString().ifBlank {
                throw ProviderException("Empty reply", ErrorCode.EMPTY_RESPONSE)
            }
        }
    }
}
