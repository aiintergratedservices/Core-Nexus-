package com.corenexus.mobile.data

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Anthropic Messages API adapter. Key travels only in the x-api-key header. */
class AnthropicClient(
    override val modelId: String,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val transport: HttpTransport = ProviderHttpGuard.defaultTransport
) : AiProvider {

    override val providerId: String = PROVIDER_ID

    override suspend fun complete(request: ProviderRequest): ProviderResult =
        ProviderHttpGuard.executeGuarded(providerId, modelId, request, dispatcher) {
            ProviderHttpGuard.validateRequest(ENDPOINT, request)
            val payload = buildRequestBody(modelId, request).toString().toByteArray(Charsets.UTF_8)
            parseResponse(
                transport(
                    ENDPOINT,
                    mapOf("x-api-key" to request.apiKey, "anthropic-version" to ANTHROPIC_VERSION),
                    payload
                )
            )
        }

    companion object {
        const val PROVIDER_ID = "anthropic"
        const val ENDPOINT = "https://api.anthropic.com/v1/messages"
        const val ANTHROPIC_VERSION = "2023-06-01"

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
            val blocks = root.optJSONArray("content")
                ?: throw ProviderException("Missing content array", ErrorCode.PARSE_ERROR)
            val reply = StringBuilder()
            for (i in 0 until blocks.length()) {
                val block = blocks.optJSONObject(i) ?: continue
                if (block.optString("type") == "text") reply.append(block.optString("text", ""))
            }
            return reply.toString().ifBlank {
                throw ProviderException("Empty reply", ErrorCode.EMPTY_RESPONSE)
            }
        }
    }
}
