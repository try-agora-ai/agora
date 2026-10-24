import type { AgentRuntime } from "@agora/domain";
import { traceModelCall, traceToolCall } from "@agora/telemetry";

/**
 * The agent runtime with its reply in the span of the call to the model (#173): the model, the tokens, the cost and
 * the duration, in the trace of the run's activity. A reply sums every call to the model it made, as its usage does.
 * #250: and each call of one of its tools in a span of its own, with the tool and how many results it gave. #315: and
 * the tokens of the section of the run's context.
 */
export function tracedAgentRuntime(runtime: AgentRuntime): AgentRuntime {
  return {
    reply: (input) =>
      traceModelCall(
        input.model,
        () =>
          runtime.reply({
            ...input,
            tools: input.tools?.map((tool) => ({
              ...tool,
              execute: (args, signal) => traceToolCall(tool.name, () => tool.execute(args, signal)),
            })),
          }),
        { contextSectionTokens: input.contextSectionTokens },
      ),
  };
}
