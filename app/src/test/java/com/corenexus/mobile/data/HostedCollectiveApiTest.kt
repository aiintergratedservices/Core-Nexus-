package com.corenexus.mobile.data

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HostedCollectiveApiTest {
    private class FakeConnection(
        url: URL,
        private val status: Int = 200,
        private val response: String = "{}",
        private val error: String = """{"error":{"code":"SCOPE_DENIED","message":"Not allowed"}}"""
    ) : HttpURLConnection(url) {
        private val requestBytes = ByteArrayOutputStream()
        val sentBody: String get() = requestBytes.toString(Charsets.UTF_8.name())

        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy(): Boolean = false
        override fun getResponseCode(): Int = status
        override fun getInputStream(): InputStream = ByteArrayInputStream(response.toByteArray())
        override fun getErrorStream(): InputStream? =
            if (status >= 400) ByteArrayInputStream(error.toByteArray()) else null
        override fun getOutputStream(): OutputStream = requestBytes
    }

    @Test
    fun `normalizes API root and accepts localhost HTTP only`() {
        assertEquals(
            "https://nexus.example.com/api/v1",
            HostedCollectiveApi.normalizeBaseUrl("https://nexus.example.com")
        )
        assertEquals(
            "https://nexus.example.com/api/v1",
            HostedCollectiveApi.normalizeBaseUrl("https://nexus.example.com/api/v1/")
        )
        assertEquals(
            "http://127.0.0.1:8787/api/v1",
            HostedCollectiveApi.normalizeBaseUrl("http://127.0.0.1:8787")
        )
    }

    @Test
    fun `rejects insecure remote and credential-bearing URLs`() {
        assertThrows(IllegalArgumentException::class.java) {
            HostedCollectiveApi.normalizeBaseUrl("http://nexus.example.com")
        }
        assertThrows(IllegalArgumentException::class.java) {
            HostedCollectiveApi.normalizeBaseUrl("https://user:pass@nexus.example.com")
        }
        assertThrows(IllegalArgumentException::class.java) {
            HostedCollectiveApi.normalizeBaseUrl("https://nexus.example.com?token=secret")
        }
        assertThrows(IllegalArgumentException::class.java) {
            HostedCollectiveApi.normalizeBaseUrl("https://nexus.example.com/other")
        }
    }

    @Test
    fun `projects sends the short lived user JWT and parses response`() = runBlocking {
        lateinit var captured: FakeConnection
        val api = HostedCollectiveApi(
            "https://nexus.example.com",
            accessToken = { "user.jwt.token" },
            connectionFactory = { url ->
                FakeConnection(url, response = """{"projects":[{"id":"one","name":"Alpha"}]}""")
                    .also { captured = it }
            }
        )

        val projects = api.projects()

        assertEquals(1, projects.length())
        assertEquals("Alpha", projects.getJSONObject(0).getString("name"))
        assertEquals("GET", captured.requestMethod)
        assertEquals("Bearer user.jwt.token", captured.getRequestProperty("Authorization"))
        assertTrue(captured.url.toString().endsWith("/api/v1/projects"))
    }

    @Test
    fun `project creation sends bounded JSON body`() = runBlocking {
        lateinit var captured: FakeConnection
        val api = HostedCollectiveApi(
            "https://nexus.example.com",
            accessToken = { "jwt" },
            connectionFactory = { url ->
                FakeConnection(url, response = """{"project":{"id":"123","name":"Alpha"}}""")
                    .also { captured = it }
            }
        )

        val project = api.createProject(" Alpha ", "A shared room")

        assertEquals("Alpha", project.getString("name"))
        assertEquals("POST", captured.requestMethod)
        assertEquals("application/json; charset=utf-8", captured.getRequestProperty("Content-Type"))
        assertTrue(captured.sentBody.contains("\"name\":\"Alpha\""))
        assertTrue(captured.sentBody.contains("\"description\":\"A shared room\""))
    }

    @Test
    fun `missing token fails before network request`() = runBlocking {
        var opened = false
        val api = HostedCollectiveApi(
            "https://nexus.example.com",
            accessToken = { null },
            connectionFactory = { opened = true; throw AssertionError("network must not be opened") }
        )

        val error = assertThrows(HostedApiException::class.java) {
            runBlocking { api.projects() }
        }
        assertEquals(401, error.status)
        assertEquals("AUTH_REQUIRED", error.code)
        assertFalse(opened)
    }

    @Test
    fun `server permission errors remain typed and sanitized`() = runBlocking {
        val api = HostedCollectiveApi(
            "https://nexus.example.com",
            accessToken = { "jwt" },
            connectionFactory = { url -> FakeConnection(url, status = 403) }
        )

        val error = assertThrows(HostedApiException::class.java) {
            runBlocking { api.projects() }
        }
        assertEquals(403, error.status)
        assertEquals("SCOPE_DENIED", error.code)
        assertEquals("Not allowed", error.message)
    }
}
