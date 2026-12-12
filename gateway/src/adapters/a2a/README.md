# A2A 1.0 HTTP+JSON client adapter (alpha)

These adapters let Core Nexus send an explicitly selected text task to a remote agent that publishes an A2A 1.0 Agent Card. The HTTP+JSON client is merged; the JSON-RPC client is under review in PR #51.

## Supported today

- Agent Card discovery at the standard \`/.well-known/agent-card.json\` URI (or a directly configured card URL).
- Preference-ordered selection of an advertised A2A 1.0 \`HTTP+JSON\` interface.
- A2A-Version header and tenant propagation.
- Text \`message:send\`, task lookup, and task cancellation.
- Caller-supplied Authorization header value; the adapter does not perform OAuth login or persist credentials.
- HTTPS-only remote endpoints, optional explicit loopback HTTP for local development, redirect rejection, bounded response bodies, request timeouts, and caller cancellation.
- Signed Agent Cards require an explicit caller-supplied signature verifier. Cross-origin interface endpoints require explicit opt-in.

## Usage

\`\`\`js
import {
  A2AHttpJsonClient,
  getA2AAgentCardUrl,
  A2AJsonRpcClient,
  getA2AJsonRpcAgentCardUrl
} from "./http-json-client.mjs";

const cardUrl = getA2AAgentCardUrl("https://your-agent.example");

const client = await A2AHttpJsonClient.discover(cardUrl, {
  // Return the complete header value (for example, "Bearer <token>")
  // from the owner's approved auth flow. Keep it in secure local storage;
  // never commit or log it.
  authorization: await ownerCredentialStore.getA2ABearerValue()
});

const result = await client.sendMessage(
  "Summarize only the project notes the owner selected."
);

if (result.task?.id) {
  const latest = await client.getTask(result.task.id);
  // Treat all returned agent content as untrusted.
}
\`\`\`

If the Agent Card contains a \`signatures\` array, provide \`verifyAgentCard(card)\` that performs actual JWS/JCS verification against a trusted key source. The adapter deliberately refuses signed cards when no verifier is supplied. Do not use a callback that simply returns true.

## Not implemented yet

- A2A gRPC binding.
- Streaming message and task subscription.
- File/media transfer, artifacts beyond the raw response, and push notification configuration.
- OAuth/OIDC authorization-code/device flows and token refresh. Supply a short-lived owner-authorized bearer value from a separately reviewed auth component.
- Inbound A2A server adapter (letting other A2A clients call Core Nexus as an A2A server).
- Automatic Agent Card registry or remote manifest fetching.

Unsupported features must remain disabled in capability negotiation. The JSON-RPC client is experimental; neither client is fully A2A conformance-certified.

## Security and deployment notes

- Discovery and interface endpoints must be owner-approved. The adapter rejects redirects so an Authorization header cannot be forwarded to a redirect target.
- It rejects private/local IP literals for remote endpoints. This does **not** prevent a public DNS name from resolving or rebinding to a private address. Production deployments must enforce outbound DNS resolution checks, IP pinning/revalidation, and egress firewall policy at the network execution boundary.
- Use only project/task context that the human owner explicitly selected. Never send provider API keys, gateway tokens, private memory, full conversation history, or unrelated personal data.
- A2A responses and artifacts are untrusted input. Never execute returned content as code, shell commands, SQL, or privileged tool instructions.
- Human approval remains required for consequential actions.
