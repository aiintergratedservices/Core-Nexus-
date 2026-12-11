package com.corenexus.mobile.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GatewayClientTest {
    @Test
    fun acceptsHttpsOriginsAndLoopbackDevelopmentOnly() {
        assertEquals("https://agent.example.com", GatewayClient.normalizeOrigin("https://agent.example.com/"))
        assertEquals("https://agent.example.com:9443", GatewayClient.normalizeOrigin("https://agent.example.com:9443"))
        assertEquals("http://127.0.0.1:8787", GatewayClient.normalizeOrigin("http://127.0.0.1:8787"))
        assertEquals("http://localhost:8787", GatewayClient.normalizeOrigin("http://localhost:8787"))
    }

    @Test
    fun rejectsCleartextRemoteOrigins() {
        assertThrows(GatewayException::class.java) {
            GatewayClient.normalizeOrigin("http://agent.example.com")
        }
    }

    @Test
    fun rejectsCredentialsPathsQueriesAndFragments() {
        assertThrows(GatewayException::class.java) {
            GatewayClient.normalizeOrigin("https://user:password@agent.example.com")
        }
        assertThrows(GatewayException::class.java) {
            GatewayClient.normalizeOrigin("https://agent.example.com/gateway")
        }
        assertThrows(GatewayException::class.java) {
            GatewayClient.normalizeOrigin("https://agent.example.com?token=secret")
        }
        assertThrows(GatewayException::class.java) {
            GatewayClient.normalizeOrigin("https://agent.example.com#fragment")
        }
    }
    @Test
    fun acceptsOnlyCompleteVersionOneGatewayDiscovery() {
        val discovery = GatewayClient.buildDiscoveryDocument(
            version = "1.0",
            gatewayId = "agent-123",
            displayName = "Independent Agent",
            capabilities = listOf("agent.invoke"),
            agentCapabilities = listOf("research"),
            supportedProviders = emptyList(),
            supportedModels = emptyList()
        )
        assertEquals("agent-123", discovery.gatewayId)
        assertEquals("Independent Agent", discovery.displayName)
        assertEquals("1.0", discovery.contractVersion)
        assertEquals(listOf("research"), discovery.agentCapabilities)
    }

    @Test
    fun rejectsUnsupportedOrIncompleteGatewayDiscovery() {
        assertThrows(GatewayException::class.java) {
            GatewayClient.buildDiscoveryDocument(
                "2.0", "agent", "Agent", emptyList(), emptyList(), emptyList(), emptyList()
            )
        }
        assertThrows(GatewayException::class.java) {
            GatewayClient.buildDiscoveryDocument(
                "1.0", "", "Agent", emptyList(), emptyList(), emptyList(), emptyList()
            )
        }
    }

}
