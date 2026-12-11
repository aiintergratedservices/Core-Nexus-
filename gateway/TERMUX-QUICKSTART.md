# Android / Termux quick-start smoke test

This starts the **example** personal agent gateway in a new directory. It does not install into, edit, or restart Kortana/K3, and it does not use ports 3000–3005.

## 1. Keep it separate

Use a new folder such as $HOME/CoreNexusGateway. Do not clone over or inside $HOME/K3-main.

~~~sh
cd "$HOME"
git clone --branch feat/universal-agent-gateway-v1 https://github.com/aiintergratedservices/Core-Nexus-.git CoreNexusGateway
cd "$HOME/CoreNexusGateway"
node --version
~~~

This runtime requires Node.js 20.3+. If Node is not already available, stop here rather than changing the existing Termux environment without reviewing the impact.

## 2. Start the example agent

Generate two secrets locally and keep them private:

~~~sh
export NEXUS_OWNER_TOKEN="$(openssl rand -hex 32)"
export NEXUS_PAIRING_CODE="$(openssl rand -hex 16)"
export NEXUS_AGENT_ADAPTER="$PWD/gateway/examples/basic-agent.mjs"
export NEXUS_GATEWAY_NAME="Example Personal Agent"
export NEXUS_AGENT_CAPABILITIES="general-assistant"
export NEXUS_SUPPORTED_PROVIDERS="local-echo"
HOST=127.0.0.1 PORT=8787 node gateway/src/cli.mjs
~~~

Keep this process in the foreground for the smoke test. It uses port 8787, not any Kortana Cascade port.

## 3. Connect from Core Nexus on the same Android device

In the Core Nexus app, open **Gateway**:

1. Enter http://127.0.0.1:8787 and tap **Discover agent**.
2. Paste the generated NEXUS_PAIRING_CODE and tap **Pair this agent**.
3. Enter a test project ID such as gateway-smoke-test.
4. Set purpose to Test the example personal agent.
5. Set capability to general-assistant; leave provider and model blank.
6. Paste NEXUS_OWNER_TOKEN into the optional owner-token field and create the task grant.
7. Enter a prompt and tap **Send task to agent**.

The example agent returns a simple response. This proves the app-to-gateway protocol, pairing, encrypted token storage, scoped grant, and invocation path. It does **not** prove Kortana is connected.

## 4. Stop

Press Ctrl+C in the Termux terminal. The example gateway's grants, tokens, and audit events are in memory and will be discarded when the process stops.

## Kortana integration is a separate next step

Do not substitute the example adapter for Kortana. Kortana's actual task-invocation endpoint and authentication scheme must first be identified through read-only inspection. Then a narrow adapter can call that verified interface while keeping Kortana's existing provider secrets and private memory inside Kortana.
