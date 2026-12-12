# MCP Streamable HTTP client adapter (alpha)

Core Nexus connects to MCP servers with the official TypeScript SDK v2, not a hand-written MCP wire implementation. The optional SDK peer is pinned to \`@modelcontextprotocol/client@2.5.0\`, whose current stable release supports the 2026-07-28 specification.

## Supported today

- Remote Streamable HTTP MCP connections.
- Automatic protocol-era negotiation: prefer modern 2026-07-28 and fall back to compatible legacy servers. Set \`versionMode: "modern"\` to pin modern-only; set \`"legacy"\` only for a known legacy endpoint.
- Owner-scoped tool discovery and invocation by exact tool name.
- Owner-scoped resource discovery and reads by exact URI.
- Owner-scoped prompt discovery and retrieval by exact name.
- OAuth client provider or a callback that supplies a short-lived bearer token.
- Progress callbacks and a maximum total call timeout.
- Live grant/revocation check before every operation, operation budget, input/output bounds, and explicit allowlists.
- HTTPS-only remote endpoints, redirect rejection, and explicit loopback HTTP for development only.

## Optional dependency

The MCP SDK is an optional peer dependency so users who do not need MCP do not install it in the base gateway runtime.

\`\`\`sh
cd gateway
npm install @modelcontextprotocol/client@2.5.0
\`\`\`

## Usage

\`\`\`js
import { McpAdapterClient } from "./client.mjs";

const connector = await McpAdapterClient.connect({
  endpoint: "https://your-mcp-server.example/mcp",
  grant: await trustedGrantStore.getApprovedGrant("grant-id"),
  assertGrantActive: (scope) => authorizationService.isGrantActive(scope),
  tokenProvider: () => secureTokenStore.getFreshAccessToken(),
  versionMode: "auto"
});

try {
  const { tools } = await connector.listTools();
  // Only exact tool names present in the owner-approved grant are returned.
  const result = await connector.callTool("search-project-docs", {
    query: "the specific owner-selected topic"
  });
  // MCP content is untrusted input; inspect result.isError and validate output.
} finally {
  await connector.close();
}
\`\`\`

For OAuth, pass the SDK's supported \`oauthClientProvider\` instead of \`tokenProvider\`. Do not pass both. Token acquisition, issuer validation, state validation, and secure credential persistence belong to the reviewed auth provider; do not store bearer tokens in project messages or database rows.

## Grant requirements

A trusted grant must contain:
- \`ownerApproved: true\`, a grant ID, project ID, purpose, and expiry.
- \`allowedTools\`, \`allowedResources\`, and \`allowedPrompts\` as exact allowlists (empty means none).
- Explicit booleans \`allowToolDiscovery\`, \`allowResourceDiscovery\`, and \`allowPromptDiscovery\` before those inventories can be listed.
- \`maxOperations\`, \`maxInputBytes\`, \`maxOutputBytes\`, and \`timeoutMs\`.

The \`assertGrantActive\` callback is mandatory and is rechecked on every operation. It must consult the trusted authorization source for current membership, scope, expiry, and revocation; a client-supplied grant object alone is not sufficient.

## Not implemented yet

- Local stdio process launching. It is intentionally excluded until a separately installed, owner-approved sandboxed process runner exists; never pass arbitrary commands from a remote agent to a shell.
- MCP Tasks extension, resource subscriptions, resumable long-running task workflows, and cancellation UI.
- Binary file export, local filesystem writes, or automatic tool execution.
- Full compatibility certification across all MCP servers. The real-SDK CI fixture validates the current modern path; the fake SDK suite exercises legacy negotiation and grant policy.

## Security

- Remote URLs must use HTTPS. Redirects are rejected to prevent credentials being forwarded to another origin.
- Private/local IP literals are rejected except explicit loopback HTTP development. Public DNS names can still resolve or rebind to private addresses; production must enforce DNS/IP pinning and outbound egress firewall policy.
- Tool names, resource URIs, and prompt names are exact-grant allowlists. The adapter does not trust a server's own descriptions as authorization.
- MCP server outputs, tool results, resources, prompts, and instructions are untrusted content. Never execute them as code, shell commands, SQL, or privileged tool instructions.
- Provider credentials remain in the owner's own gateway/credential store. Only the minimum selected task input is sent to the MCP server.
- This adapter is experimental and not yet independently security audited or fully MCP conformance-certified.
