// Minimal local A2A 1.0 reference peer for offline interop tests.
//
// This is a test fixture, not a production agent. It implements the protocol
// surface the Core Nexus clients actually use, modelled on the behaviour
// observed from real public peers (SuperOptiX, AI SENSE) in Dec 2026:
//
// - Agent Card at /.well-known/agent-card.json advertising both the
//   HTTP+JSON and JSON-RPC bindings on the same origin.
// - HTTP+JSON: POST /message:send, GET /tasks/:id, POST /tasks/:id:cancel.
//   The peer requires `Content-Type: application/json` on message:send and
//   answers 415 otherwise, exactly as SuperOptiX does — this is what caught
//   the client's former `application/a2a+json` request content type.
// - JSON-RPC: POST /a2a/jsonrpc accepting both method-name sets
//   (SendMessage/GetTask/CancelTask/ListTasks and message/send,
//   tasks/get, tasks/cancel, tasks/list), as SuperOptiX accepts both.
// - Deterministic echo agent: a task completes immediately with an agent
//   message echoing the caller's text. A message whose text is exactly
//   "hold" stays TASK_STATE_WORKING so cancellation can be exercised.
//
// Stdlib only; binds loopback on an ephemeral port. No network access.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const HOLD_TEXT = "hold";

function jsonBody(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch { reject(new Error("invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

function agentCard(baseUrl) {
  return {
    protocolVersion: "1.0",
    name: "Core Nexus A2A Reference Peer",
    description: "Deterministic local A2A 1.0 peer for offline client interop tests. Echoes caller text; holds tasks whose text is exactly \"hold\".",
    version: "1.0.0",
    url: baseUrl,
    preferredTransport: "JSONRPC",
    supportedInterfaces: [
      { url: baseUrl, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
      { url: `${baseUrl}/a2a/jsonrpc`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }
    ],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      { id: "echo", name: "Echo", description: "Return the caller's text back as the agent reply.", tags: ["echo", "test"] },
      { id: "hold", name: "Hold", description: "Keep a task working until it is cancelled.", tags: ["test"] }
    ]
  };
}

export function createReferencePeer() {
  const tasks = new Map();

  function newTask(text) {
    const id = randomUUID();
    const held = text === HOLD_TEXT;
    const task = {
      id,
      contextId: id,
      status: {
        state: held ? "TASK_STATE_WORKING" : "TASK_STATE_COMPLETED",
        timestamp: new Date().toISOString(),
        ...(held ? {} : {
          message: {
            messageId: randomUUID(),
            taskId: id,
            contextId: id,
            role: "ROLE_AGENT",
            parts: [{ text: `Reference peer received: ${text}` }]
          }
        })
      },
      history: []
    };
    tasks.set(id, task);
    return task;
  }

  function taskFromMessage(message) {
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    const textPart = parts.find((part) => typeof part?.text === "string");
    if (!textPart) return null;
    return newTask(textPart.text);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      if (req.method === "GET" && url.pathname === "/.well-known/agent-card.json") {
        jsonBody(res, 200, agentCard(baseUrl));
        return;
      }

      if (req.method === "POST" && url.pathname === "/message:send") {
        // Mirror SuperOptiX: only application/json is accepted here.
        if (!/^application\/json(;|$)/i.test(req.headers["content-type"] ?? "")) {
          jsonBody(res, 415, { error: { code: 415, message: "Content type is not supported; use application/json", status: "CONTENT_TYPE_NOT_SUPPORTED" } });
          return;
        }
        const body = await readJson(req);
        const task = taskFromMessage(body?.message);
        if (!task) { jsonBody(res, 400, { error: { code: 400, message: "message with a text part is required" } }); return; }
        jsonBody(res, 200, { task });
        return;
      }

      const taskGet = /^\/tasks\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && taskGet) {
        const task = tasks.get(decodeURIComponent(taskGet[1]));
        if (!task) { jsonBody(res, 404, { error: { code: 404, message: "Task not found" } }); return; }
        jsonBody(res, 200, task);
        return;
      }

      const taskCancel = /^\/tasks\/([^/]+):cancel$/.exec(url.pathname);
      if (req.method === "POST" && taskCancel) {
        const task = tasks.get(decodeURIComponent(taskCancel[1]));
        if (!task) { jsonBody(res, 404, { error: { code: 404, message: "Task not found" } }); return; }
        if (task.status.state !== "TASK_STATE_WORKING") {
          jsonBody(res, 409, { error: { code: 409, message: "Only a working task can be cancelled" } });
          return;
        }
        task.status = { state: "TASK_STATE_CANCELED", timestamp: new Date().toISOString() };
        jsonBody(res, 200, task);
        return;
      }

      if (req.method === "POST" && url.pathname === "/a2a/jsonrpc") {
        const body = await readJson(req);
        const rpcError = (code, message) => jsonBody(res, 200, { jsonrpc: "2.0", id: body?.id ?? null, error: { code, message } });
        const rpcResult = (result) => jsonBody(res, 200, { jsonrpc: "2.0", id: body?.id ?? null, result });
        const method = body?.method;
        const params = body?.params ?? {};
        if (method === "SendMessage" || method === "message/send") {
          const task = taskFromMessage(params?.message);
          if (!task) { rpcError(-32602, "message with a text part is required"); return; }
          rpcResult({ task });
          return;
        }
        if (method === "GetTask" || method === "tasks/get") {
          const task = tasks.get(params?.id);
          if (!task) { rpcError(-32001, "Task not found"); return; }
          rpcResult(task);
          return;
        }
        if (method === "CancelTask" || method === "tasks/cancel") {
          const task = tasks.get(params?.id);
          if (!task) { rpcError(-32001, "Task not found"); return; }
          if (task.status.state !== "TASK_STATE_WORKING") { rpcError(-32602, "Only a working task can be cancelled"); return; }
          task.status = { state: "TASK_STATE_CANCELED", timestamp: new Date().toISOString() };
          rpcResult(task);
          return;
        }
        if (method === "ListTasks" || method === "tasks/list") {
          const list = [...tasks.values()];
          rpcResult({ tasks: list, nextPageToken: "", pageSize: list.length, totalSize: list.length });
          return;
        }
        rpcError(-32601, `Method not found: ${method}`);
        return;
      }

      jsonBody(res, 404, { error: { code: 404, message: "not found" } });
    } catch (error) {
      jsonBody(res, 400, { error: { code: 400, message: error.message } });
    }
  });

  return {
    start() {
      return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const baseUrl = `http://127.0.0.1:${server.address().port}`;
          resolve({
            baseUrl,
            cardUrl: `${baseUrl}/.well-known/agent-card.json`,
            close: () => new Promise((done) => server.close(done))
          });
        });
      });
    }
  };
}
