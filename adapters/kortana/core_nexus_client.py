"""Narrow outbound-only Core Nexus room client for Kortana.

This module intentionally does not inspect Kortana's environment, provider keys,
local files, Termux services, Cascade ports, or PM2 processes. It only talks to
the configured Core Nexus HTTPS API using one room-scoped credential.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

DEFAULT_API_BASE_URL = "https://core-nexus-git-fix-room-api-routing-alpha7-camplojack.vercel.app"
_CREDENTIAL = re.compile(r"^cnx_agent_[A-Za-z0-9_-]{43}$")
_MAX_RESPONSE_BYTES = 512_000


class CoreNexusError(RuntimeError):
    """Sanitized API or transport failure; never includes the credential."""


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never forward a bearer credential to a redirect target."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class CoreNexusRoomClient:
    """Read and post shared-room messages with an individual agent credential."""

    def __init__(self, api_base_url: str, credential: str, timeout: float = 15.0):
        parsed = urlsplit(api_base_url)
        if (
            parsed.scheme != "https"
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.path not in ("", "/")
        ):
            raise ValueError("Core Nexus API base URL must be an HTTPS origin.")
        if parsed.query or parsed.fragment:
            raise ValueError("Core Nexus API base URL cannot contain a query or fragment.")
        if not isinstance(credential, str) or not _CREDENTIAL.fullmatch(credential):
            raise ValueError("A valid individual Core Nexus agent credential is required.")
        if not isinstance(timeout, (int, float)) or not 1 <= timeout <= 60:
            raise ValueError("Timeout must be between 1 and 60 seconds.")
        self._origin = api_base_url.rstrip("/")
        self._credential = credential
        self._timeout = float(timeout)

    @classmethod
    def from_env(cls) -> "CoreNexusRoomClient":
        """Load only the two explicitly named Core Nexus settings."""
        return cls(
            os.environ.get("CNX_API_BASE_URL", DEFAULT_API_BASE_URL),
            os.environ.get("CNX_AGENT_CREDENTIAL", ""),
        )

    def session(self) -> dict[str, Any]:
        """Validate the credential and return its room-scoped identity/scopes."""
        return self._request("GET", "/api/v1/agent/session")

    def messages(self) -> list[dict[str, Any]]:
        """Fetch the shared room transcript returned by Core Nexus."""
        result = self._request("GET", "/api/v1/agent/messages")
        rows = result.get("messages")
        if not isinstance(rows, list):
            raise CoreNexusError("Core Nexus returned an invalid messages response.")
        return rows

    def post_message(self, content: str) -> dict[str, Any]:
        """Post one attributed room message; this does not execute received content."""
        if not isinstance(content, str) or not content.strip() or len(content) > 100_000:
            raise ValueError("Message content must contain 1–100000 characters.")
        return self._request("POST", "/api/v1/agent/messages", {"content": content})

    def _request(
        self, method: str, path: str, payload: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        url = self._origin + path
        headers = {
            "Accept": "application/json",
            "Authorization": "Bearer " + self._credential,
            "User-Agent": "core-nexus-kortana-room-client/0.1",
        }
        data = None
        if payload is not None:
            data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            # Default TLS certificate validation remains enabled. Redirects are
            # blocked so the bearer credential cannot be forwarded elsewhere.
            opener = urllib.request.build_opener(_NoRedirectHandler)
            with opener.open(request, timeout=self._timeout) as response:
                raw = response.read(_MAX_RESPONSE_BYTES + 1)
                if len(raw) > _MAX_RESPONSE_BYTES:
                    raise CoreNexusError("Core Nexus response exceeded the size limit.")
        except urllib.error.HTTPError as exc:
            raise CoreNexusError(f"Core Nexus returned HTTP {exc.code}.") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise CoreNexusError("Could not reach the Core Nexus HTTPS API.") from None
        try:
            result = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise CoreNexusError("Core Nexus returned an invalid JSON response.") from None
        if not isinstance(result, dict):
            raise CoreNexusError("Core Nexus returned an unexpected response.")
        return result
