package com.corenexus.mobile.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** Unified contract for every completion provider. */
interface AiProvider {
    val providerId: String
    val modelId: String

    suspend fun complete(request: ProviderRequest): ProviderResult
}

/** Transport seam: (endpoint, headers, utf8 body) -> raw response text. Replaced in tests. */
typealias HttpTransport = (String, Map<String, String>, ByteArray) -> String

class ProviderRequest(
    val apiKey: String,
    val prompt: String,
    val maxTokens: Int = 512
) {
    /** Never print the key, even in debugger or log output. */
    override fun toString(): String =
        "ProviderRequest(apiKey=[REDACTED], promptChars=${prompt.length}, maxTokens=$maxTokens)"
}

sealed interface ProviderResult {
    val providerId: String
    val modelId: String
    val elapsedMs: Long

    data class Success(
        override val providerId: String,
        override val modelId: String,
        override val elapsedMs: Long,
        val text: String
    ) : ProviderResult

    data class Error(
        override val providerId: String,
        override val modelId: String,
        override val elapsedMs: Long,
        val code: ErrorCode,
        val message: String
    ) : ProviderResult
}

enum class ErrorCode {
    INVALID_REQUEST,
    INSECURE_ENDPOINT,
    HTTP_ERROR,
    EMPTY_RESPONSE,
    BLOCKED_CONTENT,
    PARSE_ERROR,
    RESPONSE_TOO_LARGE,
    NETWORK_ERROR
}

class ProviderException(
    message: String,
    val code: ErrorCode = ErrorCode.HTTP_ERROR
) : Exception(message)

/** Shared safeguards: HTTPS only, timeouts, size caps, off-main-thread execution, redaction. */
object ProviderHttpGuard {
    const val MAX_PROMPT_CHARS = 4_000
    const val MAX_RESPONSE_BYTES = 262_144
    const val CONNECT_TIMEOUT_MS = 15_000
    const val READ_TIMEOUT_MS = 60_000

    val defaultTransport: HttpTransport = { url, headers, body ->
        openHttpsPost(url, headers, body)
    }

    fun validateRequest(endpoint: String, request: ProviderRequest) {
        if (!endpoint.startsWith("https://")) {
            throw ProviderException("Provider endpoint must use HTTPS", ErrorCode.INSECURE_ENDPOINT)
        }
        if (request.apiKey.isBlank()) {
            throw ProviderException("Missing API key", ErrorCode.INVALID_REQUEST)
        }
        if (request.prompt.isBlank() || request.prompt.length > MAX_PROMPT_CHARS) {
            throw ProviderException(
                "Prompt must be between 1 and $MAX_PROMPT_CHARS characters",
                ErrorCode.INVALID_REQUEST
            )
        }
        if (request.maxTokens !in 1..8_192) {
            throw ProviderException("maxTokens out of range", ErrorCode.INVALID_REQUEST)
        }
    }

    fun openHttpsPost(
        endpoint: String,
        headers: Map<String, String>,
        payloadUtf8: ByteArray
    ): String {
        if (!endpoint.startsWith("https://")) {
            throw ProviderException("Provider endpoint must use HTTPS", ErrorCode.INSECURE_ENDPOINT)
        }
        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            instanceFollowRedirects = false
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
        }
        try {
            conn.outputStream.use { it.write(payloadUtf8) }
            val status = conn.responseCode
            if (status !in 200..299) {
                throw ProviderException("HTTP $status", ErrorCode.HTTP_ERROR)
            }
            return readBoundedUtf8(conn.inputStream, MAX_RESPONSE_BYTES)
        } finally {
            conn.disconnect()
        }
    }

    fun readBoundedUtf8(stream: InputStream, maxBytes: Int = MAX_RESPONSE_BYTES): String {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var total = 0
        stream.use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read == -1) break
                total += read
                if (total > maxBytes) {
                    throw ProviderException("Response exceeded $maxBytes bytes", ErrorCode.RESPONSE_TOO_LARGE)
                }
                out.write(buffer, 0, read)
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }

    fun sanitizeMessage(raw: String?, apiKey: String): String {
        var msg = (raw ?: "Request failed").replace(Regex("[\\r\\n\\t]+"), " ").trim()
        val key = apiKey.trim()
        if (key.isNotEmpty()) msg = msg.replace(key, "[REDACTED]")
        msg = msg.replace(Regex("(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,})"), "[REDACTED]")
        return msg.take(240).ifBlank { "Request failed" }
    }

    /** Runs a blocking transport call on [dispatcher] and maps every outcome to a [ProviderResult]. */
    suspend fun executeGuarded(
        providerId: String,
        modelId: String,
        request: ProviderRequest,
        dispatcher: CoroutineDispatcher,
        block: () -> String
    ): ProviderResult = withContext(dispatcher) {
        val start = System.nanoTime()
        fun elapsed(): Long = ((System.nanoTime() - start) / 1_000_000L).coerceAtLeast(0L)
        try {
            val reply = block()
            ProviderResult.Success(providerId = providerId, modelId = modelId, elapsedMs = elapsed(), text = reply)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ProviderException) {
            ProviderResult.Error(
                providerId = providerId,
                modelId = modelId,
                elapsedMs = elapsed(),
                code = e.code,
                message = sanitizeMessage(e.message, request.apiKey)
            )
        } catch (e: Exception) {
            ProviderResult.Error(
                providerId = providerId,
                modelId = modelId,
                elapsedMs = elapsed(),
                code = ErrorCode.NETWORK_ERROR,
                message = sanitizeMessage("${e.javaClass.simpleName}: ${e.message ?: ""}", request.apiKey)
            )
        }
    }
}
