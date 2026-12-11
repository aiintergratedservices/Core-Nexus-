package com.corenexus.mobile.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostedApiClientTest {
    @Test
    fun `accepts HTTPS API origins only`() {
        assertTrue(HostedApiClient.isSecureBaseUrl("https://core-nexus.example.com"))
        assertTrue(HostedApiClient.isSecureBaseUrl("https://core-nexus.example.com/"))
    }

    @Test
    fun `rejects insecure or ambiguous API base URLs`() {
        assertFalse(HostedApiClient.isSecureBaseUrl(""))
        assertFalse(HostedApiClient.isSecureBaseUrl("http://core-nexus.example.com"))
        assertFalse(HostedApiClient.isSecureBaseUrl("https://user:pass@core-nexus.example.com"))
        assertFalse(HostedApiClient.isSecureBaseUrl("https://core-nexus.example.com/api/v1"))
        assertFalse(HostedApiClient.isSecureBaseUrl("https://core-nexus.example.com?token=secret"))
        assertFalse(HostedApiClient.isSecureBaseUrl("https://core-nexus.example.com#fragment"))
    }
}
