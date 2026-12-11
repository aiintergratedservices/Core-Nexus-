/**
 * Smoke-test adapter. Replace this function with a narrow call into your existing agent.
 * This example intentionally has no provider credentials, memory access, or tools.
 */
export async function invoke({ provider, model, input, signal }) {
  if (signal?.aborted) throw new Error("Invocation cancelled");
  if (provider !== "local-echo" || model !== "echo-v1") {
    throw new Error("This example only supports local-echo/echo-v1");
  }
  return `Example personal agent received a task-scoped request: ${input}`;
}
