import type { AgentRuntime } from "@agora/domain";
import { traceModelCall } from "@agora/telemetry";

/**
 * The agent runtime with its reply in the span of the call to the model (#173): the model, the tokens, the cost and
 * the duration, in the trace of the run's activity. A reply sums every call to the model it made, as its usage does.
 */
export function tracedAgentRuntime(runtime: AgentRuntime): AgentRuntime {
  return { reply: (input) => traceModelCall(input.model, () => runtime.reply(input)) };
}
