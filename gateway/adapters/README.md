# Core Nexus adapter manifests and conformance

An adapter manifest describes how a connector works. It is not proof of compatibility and never grants access. The server must independently authenticate the owner, validate the connector, negotiate the feature intersection, and issue a task-scoped grant.

## Files

- adapter-manifest.schema.json — JSON Schema 2020-12 for adapter metadata.
- examples/minimal-webhook.adapter.json — illustrative text-only signed-webhook bridge.
- examples/a2a-http-json.adapter.json — experimental outbound A2A 1.0 HTTP+JSON client.
- examples/manual-relay.adapter.json — explicit human-mediated fallback for closed assistants with no machine interface.
- conformance/ — protocol-neutral cases that future runners must execute.

## Compatibility lifecycle

1. Parse and validate the manifest against the schema.
2. Verify source, maintainer, package integrity, declared protocol/version, and endpoint ownership.
3. Negotiate the feature intersection: adapter declaration ∩ tested adapter support ∩ Core Nexus support ∩ owner grant ∩ project/task policy.
4. Reject unknown permissions and unsafe security declarations. A declared capability is not trusted until tested.
5. Run the conformance and security suite against a sandboxed test peer.
6. Assign an honest label: native, standards-compatible, bridge-connected, manual relay, or unverified.
7. Sign/version the approved adapter release and monitor revocations/advisories.

## Non-negotiable behavior

- Never infer support from the assistant's brand, model, or framework.
- Never interpret manifest permissions as user consent.
- Never give an adapter direct Supabase credentials or bypass the canonical task broker.
- Remote endpoints require TLS and SSRF/redirect protections.
- Local process adapters require explicit installation, executable allowlists, minimal environment, isolated filesystem/network, resource limits, and owner approval.
- Unknown optional metadata can be preserved; unknown permission semantics fail closed.
- Manual relay is visibly manual. Do not display it as a live agent connection.

## Feature negotiation

For every feature, Core Nexus uses the intersection of the adapter's declared features, conformance-tested features, server implementation, owner grant, and project policy. Missing capabilities produce limited mode with a user-visible explanation. A text-only peer must never be shown media, streaming, or cancellation controls that it cannot support.

## Conformance cases

The conformance directory defines portable cases independent of any one framework or SDK. A future runner should consume the fixtures in Python, Node, Go, Rust, Java, .NET, and other implementations. Test evidence must include exact adapter version, protocol revision, runner version, timestamp, passed/failed cases, and security findings.

## Validate a manifest locally

From `gateway/`:

```sh
npm test
npm run validate:adapter -- adapters/examples/minimal-webhook.adapter.json
```

The validator checks the published schema keywords currently used by the manifest, rejects unknown fields, requires HTTPS for remote and managed connectors, rejects private/local IP literals and embedded endpoint credentials, and verifies requested permissions are declared capabilities. Capability negotiation is fail-closed across declared, conformance-tested, platform-supported, owner-granted, and project-policy capabilities/features.

Validation is not a compatibility certification, a security audit, owner approval, or permission to execute a connector. DNS resolution and outbound request policy must still be enforced by the eventual network execution boundary to prevent DNS rebinding and SSRF. The initial A2A 1.0 HTTP+JSON client supports Agent Card discovery, explicit interface selection, text message submission, task lookup/cancellation, bearer-header injection supplied by the owner, bounded responses, request timeouts, and redirect rejection. JSON-RPC and gRPC bindings, streaming, media transfer, OAuth acquisition, and remote push callbacks are not implemented yet. It does not execute third-party adapter code, fetch manifests from the network, or persist an adapter registry. Signed distribution, sandboxed execution, protocol bridges, and a cross-language conformance runner remain future work.
