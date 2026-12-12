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

    def test_requires_https_and_individual_credential(self):
        with self.assertRaises(ValueError):
            CoreNexusRoomClient("http://example.invalid", TOKEN)
        with self.assertRaises(ValueError):
            CoreNexusRoomClient("https://example.invalid", "not-a-token")

    @patch("core_nexus_client.urllib.request.build_opener")
    def test_session_uses_bearer_and_returns_identity(self, open_url):
        open_url.return_value.open.return_value = FakeResponse({"agent": {"displayName": "Kortana"}})
        result = self.client.session()
        self.assertEqual(result["agent"]["displayName"], "Kortana")
        request = open_url.return_value.open.call_args.args[0]
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.get_header("Authorization"), "Bearer " + TOKEN)

    @patch("core_nexus_client.urllib.request.urlopen")
    def test_messages_and_post(self, open_url):
        open_url.return_value = FakeResponse({"messages": [{"content": "hello"}]})
        self.assertEqual(self.client.messages()[0]["content"], "hello")
        open_url.return_value = FakeResponse({"messageId": "message-1"})
        self.assertEqual(self.client.post_message("hello")["messageId"], "message-1")
        request = open_url.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data), {"content": "hello"})

    def test_redirects_are_never_followed(self):\n        handler = _NoRedirectHandler()\n        self.assertIsNone(handler.redirect_request(None, None, 302, "Found", {}, "https://other.example/"))\n\n    def test_rejects_empty_or_oversized_message(self):
        with self.assertRaises(ValueError):
            self.client.post_message(" ")
        with self.assertRaises(ValueError):
            self.client.post_message("x" * 100_001)

    @patch("core_nexus_client.urllib.request.urlopen")
    def test_transport_error_does_not_leak_credential(self, open_url):
        import urllib.error
        open_url.return_value.open.side_effect = urllib.error.URLError("private detail")
        with self.assertRaises(CoreNexusError) as raised:
            self.client.session()
        self.assertNotIn(TOKEN, str(raised.exception))
        self.assertNotIn("private detail", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
