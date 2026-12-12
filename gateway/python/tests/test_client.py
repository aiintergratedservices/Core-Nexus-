import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from core_nexus_gateway import GatewayClient, GatewayError


class Handler(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *_args):
        pass

    def send_json(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        type(self).seen.append(("GET", self.path, self.headers.get("Authorization")))
        if self.path == "/.well-known/personal-agent-gateway":
            return self.send_json(200, {"contractVersion": "1.0", "displayName": "Test Agent", "agentCapabilities": ["general-assistant"]})
        if self.path == "/v1/owner/overview":
            return self.send_json(200, {"connections": [], "grants": [], "audit": []})
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:1/steal")
            self.end_headers()
            return
        return self.send_json(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        type(self).seen.append(("POST", self.path, self.headers.get("Authorization"), body))
        if self.path == "/v1/pairing/exchange":
            return self.send_json(201, {"accessToken": "paired-secret", "connectionId": "connection-123"})
        if self.path == "/v1/grants":
            return self.send_json(201, {"grantId": "grant-123", **body})
        if self.path == "/v1/invocations":
            return self.send_json(200, {"status": "completed", "output": "Hello from the test agent"})
        if self.path.endswith("/revoke"):
            return self.send_json(200, {"revoked": True})
        return self.send_json(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})


class GatewayClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        Handler.seen = []
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self):
        Handler.seen = []

    def test_public_discovery(self):
        result = GatewayClient(self.base_url).discover()
        self.assertEqual(result["displayName"], "Test Agent")
        self.assertIsNone(Handler.seen[-1][2])

    def test_pair_stores_access_token_in_memory(self):
        client = GatewayClient(self.base_url)
        result = client.pair("approved-code")
        self.assertEqual(client.access_token, "paired-secret")
        self.assertEqual(client.connection_id, "connection-123")
        self.assertEqual(result["connectionId"], "connection-123")

    def test_grant_requires_owner_token_and_uses_it(self):
        client = GatewayClient(self.base_url, owner_token="owner-secret")
        result = client.create_grant(
            connection_id="connection-123", project_id="project-123",
            purpose="Review selected brief", allowed_capabilities=["general-assistant"],
            expires_at="2027-01-01T00:00:00Z",
        )
        self.assertEqual(result["grantId"], "grant-123")
        self.assertEqual(Handler.seen[-1][2], "Bearer owner-secret")

    def test_invoke_uses_paired_token_and_request_id(self):
        client = GatewayClient(self.base_url, access_token="paired-secret")
        result = client.invoke(
            grant_id="grant-123", project_id="project-123",
            purpose="Review selected brief", capability="general-assistant",
            input_text="Selected context only",
        )
        self.assertEqual(result["output"], "Hello from the test agent")
        method, path, auth, payload = Handler.seen[-1]
        self.assertEqual((method, path), ("POST", "/v1/invocations"))
        self.assertEqual(auth, "Bearer paired-secret")
        self.assertTrue(payload["requestId"])
        self.assertTrue(payload["sentAt"].endswith("Z"))

    def test_remote_http_is_rejected(self):
        with self.assertRaises(ValueError):
            GatewayClient("http://agent.example.com")

    def test_owner_overview_requires_owner_token(self):
        with self.assertRaises(ValueError):
            GatewayClient(self.base_url).owner_overview()

    def test_http_error_is_structured(self):
        with self.assertRaises(GatewayError) as caught:
            GatewayClient(self.base_url)._request("GET", "missing")
        self.assertEqual(caught.exception.code, "NOT_FOUND")
        self.assertEqual(caught.exception.status, 404)

    def test_redirect_is_not_followed(self):
        with self.assertRaises(GatewayError) as caught:
            GatewayClient(self.base_url, access_token="secret")._request("GET", "redirect", token="secret")
        self.assertEqual(caught.exception.status, 302)


if __name__ == "__main__":
    unittest.main()
