"""Dependency-free Python client for the Core Nexus Personal Agent Gateway."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

from .errors import GatewayError


class _NoRedirect(HTTPRedirectHandler):
    """Prevent bearer credentials from being forwarded to redirect targets."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GatewayClient:
    """Synchronous standard-library client for a compatible gateway.

    Remote gateways require HTTPS. Plain HTTP is accepted only on loopback.
    Credentials remain in memory; the embedding application owns secure storage.
    """
    def __init__(
        self,
        base_url: str,
        *,
        access_token: str | None = None,
        owner_token: str | None = None,
        timeout: float = 15.0,
        max_response_bytes: int = 1_048_576,
    ) -> None:
        parsed = urlsplit(base_url)
        if parsed.scheme not in ("https", "http") or not parsed.hostname:
            raise ValueError("base_url must be an absolute HTTPS URL")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("base_url must not contain credentials, query, or fragment")
        loopback = parsed.hostname.lower() in ("localhost", "127.0.0.1", "::1")
        if parsed.scheme != "https" and not (parsed.scheme == "http" and loopback):
            raise ValueError("remote gateway URLs must use HTTPS")
        if timeout <= 0 or timeout > 300:
            raise ValueError("timeout must be between 0 and 300 seconds")
        if max_response_bytes < 1024 or max_response_bytes > 10_485_760:
            raise ValueError("max_response_bytes must be between 1 KiB and 10 MiB")
        self.base_url = base_url.rstrip("/") + "/"
        self.access_token = access_token
        self.owner_token = owner_token
        self.timeout = timeout
        self.max_response_bytes = max_response_bytes
        self.connection_id: str | None = None
        self._opener = build_opener(_NoRedirect(), HTTPSHandler())

    def _url(self, path: str) -> str:
        if path.startswith("/") or ".." in path.split("/"):
            raise ValueError("gateway path must be relative and cannot traverse directories")
        return urljoin(self.base_url, path)

    def _request(
        self, method: str, path: str, *,
        payload: dict[str, Any] | None = None, token: str | None = None,
    ) -> dict[str, Any]:
        headers = {"Accept": "application/json"}
        data = None
        if payload is not None:
            data = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = Request(self._url(path), data=data, headers=headers, method=method)
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(self.max_response_bytes + 1)
                status = response.status
        except HTTPError as error:
            raw = error.read(min(self.max_response_bytes, 16_384))
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                body = {}
            detail = body.get("error", {}) if isinstance(body, dict) else {}
            raise GatewayError(
                error.code,
                str(detail.get("code", "HTTP_ERROR")),
                str(detail.get("message", "Gateway request failed.")),
            ) from None
        except (URLError, TimeoutError):
            raise GatewayError(0, "CONNECTION_FAILED", "Could not reach the personal-agent gateway.") from None
        if len(raw) > self.max_response_bytes:
            raise GatewayError(status, "RESPONSE_TOO_LARGE", "Gateway response exceeded the configured size limit.")
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise GatewayError(status, "INVALID_RESPONSE", "Gateway returned invalid JSON.") from None
        if not isinstance(body, dict):
            raise GatewayError(status, "INVALID_RESPONSE", "Gateway response must be a JSON object.")
        return body

    def discover(self) -> dict[str, Any]:
        """Read public capability metadata."""
        return self._request("GET", ".well-known/personal-agent-gateway")

    def pair(self, pairing_code: str) -> dict[str, Any]:
        """Exchange an owner-approved one-time pairing code."""
        if not isinstance(pairing_code, str) or not pairing_code:
            raise ValueError("pairing_code is required")
        result = self._request("POST", "v1/pairing/exchange", payload={"pairingCode": pairing_code})
        token, connection_id = result.get("accessToken"), result.get("connectionId")
        if not isinstance(token, str) or not isinstance(connection_id, str):
            raise GatewayError(502, "INVALID_PAIRING_RESPONSE", "Gateway pairing response was incomplete.")
        self.access_token, self.connection_id = token, connection_id
        return result

    def create_grant(
        self, *, connection_id: str, project_id: str, purpose: str, expires_at: str,
        allowed_capabilities: list[str] | None = None,
        allowed_providers: list[str] | None = None,
        allowed_models: list[str] | None = None,
        max_input_chars: int = 4000, max_output_chars: int = 12000,
        max_invocations: int = 20,
    ) -> dict[str, Any]:
        """Create a narrow owner-approved grant for one project and purpose."""
        if not self.owner_token:
            raise ValueError("owner_token is required to create a grant")
        payload = {
            "connectionId": connection_id, "projectId": project_id, "purpose": purpose,
            "expiresAt": expires_at, "allowedCapabilities": allowed_capabilities or [],
            "allowedProviders": allowed_providers or [], "allowedModels": allowed_models or [],
            "maxInputChars": max_input_chars, "maxOutputChars": max_output_chars,
            "maxInvocations": max_invocations,
        }
        return self._request("POST", "v1/grants", payload=payload, token=self.owner_token)

    def invoke(
        self, *, grant_id: str, project_id: str, purpose: str, input_text: str,
        capability: str | None = None, provider: str | None = None,
        model: str | None = None, request_id: str | None = None,
    ) -> dict[str, Any]:
        """Invoke the agent using only explicitly selected task context."""
        if not self.access_token:
            raise ValueError("access_token is required; pair this client first")
        if not isinstance(input_text, str) or not input_text:
            raise ValueError("input_text must be a non-empty string")
        if not capability and not (provider and model):
            raise ValueError("specify a capability or both provider and model")
        payload: dict[str, Any] = {
            "requestId": request_id or str(uuid.uuid4()),
            "sentAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "grantId": grant_id, "projectId": project_id, "purpose": purpose,
            "input": input_text,
        }
        if capability:
            payload["capability"] = capability
        if provider:
            payload["provider"] = provider
        if model:
            payload["model"] = model
        return self._request("POST", "v1/invocations", payload=payload, token=self.access_token)

    def revoke_grant(self, grant_id: str) -> dict[str, Any]:
        """Revoke one grant using the owner credential."""
        if not self.owner_token:
            raise ValueError("owner_token is required to revoke a grant")
        return self._request("POST", f"v1/grants/{grant_id}/revoke", token=self.owner_token)

    def revoke_connection(self, connection_id: str) -> dict[str, Any]:
        """Disconnect a paired installation using the owner credential."""
        if not self.owner_token:
            raise ValueError("owner_token is required to revoke a connection")
        return self._request("POST", f"v1/connections/{connection_id}/revoke", token=self.owner_token)

    def owner_overview(self) -> dict[str, Any]:
        """Read owner-only connection, grant, and bounded audit metadata."""
        if not self.owner_token:
            raise ValueError("owner_token is required to read the owner overview")
        return self._request("GET", "v1/owner/overview", token=self.owner_token)
