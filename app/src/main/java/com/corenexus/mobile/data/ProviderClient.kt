package com.corenexus.mobile.data

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** OpenAI-compatible chat-completions adapter. Key travels only in the Authorization header. */
class ProviderClient(
    private val baseUrl: String,
    override val modelId: String,
    override val providerId: String = PROVIDER_ID,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val transport: HttpTransport = ProviderHttpGuard.defaultTransport
) : AiProvider {

    override suspend fun complete(request: ProviderRequest): ProviderResult =
        ProviderHttpGuard.executeGuarded(providerId, modelId, request, dispatcher) {
            ProviderHttpGuard.validateRequest(baseUrl, request)
            val endpoint = "${baseUrl.trimEnd('/')}/chat/completions"
            val payload = buildRequestBody(modelId, request).toString().toByteArray(Charsets.UTF_8)
            parseResponse(transport(endpoint, mapOf("Authorization" to "Bearer ${request.apiKey}"), payload))
        }

    companion object {
        const val PROVIDER_ID = "openai"

        fun buildRequestBody(model: String, request: ProviderRequest): JSONObject =
            JSONObject()
                .put("model", model)
                .put("max_tokens", request.maxTokens)
                .put(
                    "messages",
                    JSONArray().put(JSONObject().put("role", "user").put("content", request.prompt))
                )

        fun parseResponse(rawJson: String): String {
            val root = try {
                JSONObject(rawJson)
            } catch (e: JSONException) {
                throw ProviderException("Malformed JSON response", ErrorCode.PARSE_ERROR)
            }
            val choices = root.optJSONArray("choices")
            if (choices == null || choices.length() == 0) {
                throw ProviderException("No choices returned", ErrorCode.EMPTY_RESPONSE)
            }
            val message = choices.optJSONObject(0)?.optJSONObject("message")
                ?: throw ProviderException("Missing message", ErrorCode.PARSE_ERROR)
            return message.optString("content", "").ifBlank {
                throw ProviderException("Empty reply", ErrorCode.EMPTY_RESPONSE)
            }
        }
    }
}
