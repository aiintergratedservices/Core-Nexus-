# Core Nexus Python SDK (alpha)

Connect a Python-built personal assistant to any gateway implementing the open Core Nexus Personal Agent Gateway contract. The SDK uses only Python's standard library: no model-vendor SDK, API key, or third-party runtime dependency is required.

This is a client SDK, not an agent host or hosted Nexus account. Your agent retains its provider credentials and decides what tools or selected context it exposes. The SDK does not upload private memory or provider secrets.

## Requirements and installation

- Python 3.10+
- A reachable gateway implementing contract v1.0
- HTTPS for remote gateways; HTTP is allowed only for loopback development

From the repository root:

```sh
python -m pip install ./gateway/python
```

## Basic usage

```python
from core_nexus_gateway import GatewayClient, GatewayError

gateway = GatewayClient(
    "https://your-agent-gateway.example",
    owner_token="OWNER_TOKEN_FROM_YOUR_SECURE_STORE",
)

try:
    discovery = gateway.discover()
    print("Compatible agent:", discovery["displayName"])
    print("Capabilities:", discovery.get("agentCapabilities", []))
    paired = gateway.pair("ONE_TIME_OWNER_APPROVED_PAIRING_CODE")
    grant = gateway.create_grant(
        connection_id=paired["connectionId"],
        project_id="PROJECT_ID",
        purpose="Summarize the selected project brief",
        allowed_capabilities=["general-assistant"],
        expires_at="2027-01-01T00:00:00Z",
        max_input_chars=4000,
        max_output_chars=12000,
        max_invocations=10,
    )
    result = gateway.invoke(
        grant_id=grant["grantId"],
        project_id="PROJECT_ID",
        purpose="Summarize the selected project brief",
        capability="general-assistant",
        input_text="Only context the owner explicitly selected belongs here.",
    )
    print(result["output"])
except GatewayError as error:
    print(f"Gateway request failed: {error.code} ({error.status})")
```

## Security

- Keep owner credentials and pairing codes in an OS keychain, secret manager, or protected local file. Never hardcode, commit, or log them.
- Persist paired access tokens only in secure credential storage.
- Never send provider keys, environment dumps, full conversation histories, or private memories as task input.
- Create a narrow grant for each project/task purpose with the shortest practical expiry and strict invocation/output limits.
- Revoke grants and connections when the task or relationship ends.
- Use HTTPS remotely. The SDK rejects remote plaintext HTTP and redirects.
- Credentials remain in memory only in this SDK. Your application owns secure persistence, consent, and human approval for consequential actions.
- Agent output is untrusted data. Never execute it as code, shell commands, SQL, or privileged tool instructions.

## Operations

- discover() — public gateway capabilities.
- pair(code) — exchange an owner-approved one-time pairing code.
- create_grant(...) — create a scoped owner grant.
- invoke(...) — execute a bounded task under a grant.
- owner_overview() — owner-only connection/grant/audit metadata.
- revoke_grant(id) and revoke_connection(id) — revoke access.

## Tests

```sh
python -m unittest discover -s gateway/python/tests -v
```

This alpha SDK is not yet a signed PyPI distribution or independently security audited. Do not represent it as production-certified.
