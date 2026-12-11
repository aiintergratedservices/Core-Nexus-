/**
 * Credential-free smoke-test personal agent.
 * It can be invoked as an agent capability without naming any model vendor.
 */
export async function invoke({ capability, provider, model, input, signal }) {
  if (signal?.aborted) throw new Error("Invocation cancelled");
  if (capability === "general-assistant") {
    return `Independent personal agent completed the task: ${input}`;
  }
  if (provider === "local-echo" && model === "echo-v1") {
    return `Example personal agent received a provider-routed request: ${input}`;
  }
  throw new Error("Unsupported capability or provider/model route");
}
