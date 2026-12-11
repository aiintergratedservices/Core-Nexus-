package com.corenexus.mobile.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.json.JSONObject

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
        val discovery = GatewayClient.parseDiscoveryDocument(
            JSONObject()
                .put("contractVersion", "1.0")
                .put("gatewayId", "agent-123")
                .put("displayName", "Independent Agent")
                .put("capabilities", org.json.JSONArray().put("agent.invoke"))
                .put("agentCapabilities", org.json.JSONArray().put("research"))
        )
        assertEquals("agent-123", discovery.gatewayId)
        assertEquals("Independent Agent", discovery.displayName)
        assertEquals("1.0", discovery.contractVersion)
        assertEquals(listOf("research"), discovery.agentCapabilities)
    }

    @Test
    fun rejectsUnsupportedOrIncompleteGatewayDiscovery() {
        assertThrows(GatewayException::class.java) {
            GatewayClient.parseDiscoveryDocument(
                JSONObject().put("contractVersion", "2.0").put("gatewayId", "agent").put("displayName", "Agent")
            )
        }
        assertThrows(GatewayException::class.java) {
            GatewayClient.parseDiscoveryDocument(
                JSONObject().put("contractVersion", "1.0").put("displayName", "Agent")
            )
        }
    }

}
