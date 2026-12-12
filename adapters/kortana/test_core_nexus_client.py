import json
import unittest
from unittest.mock import patch

from core_nexus_client import CoreNexusError, CoreNexusRoomClient, _NoRedirectHandler

TOKEN = "cnx_agent_" + "a" * 43


class FakeResponse:
    def __init__(self, payload):
        self.payload = json.dumps(payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, limit=-1):
        return self.payload[:limit]


class RoomClientTests(unittest.TestCase):
    def setUp(self):
        self.client = CoreNexusRoomClient("https://example.invalid", TOKEN)

    def test_requires_https_origin_and_individual_credential(self):
        for url in ("http://example.invalid", "https://user:pass@example.invalid", "https://example.invalid/path"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                CoreNexusRoomClient(url, TOKEN)
        with self.assertRaises(ValueError):
            CoreNexusRoomClient("https://example.invalid", "not-a-token")

    def test_redirects_are_blocked(self):
        handler = _NoRedirectHandler()
        self.assertIsNone(handler.redirect_request(None, None, 302, "Found", {}, "https://elsewhere.invalid/"))

    @patch("core_nexus_client.urllib.request.build_opener")
    def test_session_uses_bearer_and_returns_identity(self, build_opener):
        opener = build_opener.return_value
        opener.open.return_value = FakeResponse({"agent": {"displayName": "Kortana"}})
        result = self.client.session()
        self.assertEqual(result["agent"]["displayName"], "Kortana")
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.get_header("Authorization"), "Bearer " + TOKEN)

    @patch("core_nexus_client.urllib.request.build_opener")
    def test_messages_and_post(self, build_opener):
        opener = build_opener.return_value
        opener.open.return_value = FakeResponse({"messages": [{"content": "hello"}]})
        self.assertEqual(self.client.messages()[0]["content"], "hello")
        opener.open.return_value = FakeResponse({"messageId": "message-1"})
        self.assertEqual(self.client.post_message("hello")["messageId"], "message-1")
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data), {"content": "hello"})

    def test_rejects_empty_or_oversized_message(self):
        with self.assertRaises(ValueError):
            self.client.post_message(" ")
        with self.assertRaises(ValueError):
            self.client.post_message("x" * 100_001)

    @patch("core_nexus_client.urllib.request.build_opener")
    def test_transport_error_does_not_leak_credential_or_details(self, build_opener):
        import urllib.error
        build_opener.return_value.open.side_effect = urllib.error.URLError("private detail")
        with self.assertRaises(CoreNexusError) as raised:
            self.client.session()
        self.assertNotIn(TOKEN, str(raised.exception))
        self.assertNotIn("private detail", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
