import { type AgentRuntime, type AgentTool, configuredSubscriptionModel } from "@agora/domain";
import { recordContextCut, traceMcpToolCall, traceModelCall, traceToolCall } from "@agora/telemetry";

/** #250: a tool whose every call runs in a span of its own; #384: an operation of a Tool in the span of its kind. */
function tracedTool(tool: AgentTool): AgentTool {
  if (!("inputSchema" in tool)) {
    return {
      ...tool,
      execute: (args: Record<string, string>, signal: AbortSignal) =>
        traceToolCall(tool.name, () => tool.execute(args, signal)),
    };
  }
  const { trace } = tool;
  return {
    ...tool,
    execute: (args: Record<string, unknown>, signal: AbortSignal) =>
      trace === undefined
        ? traceToolCall(tool.name, () => tool.execute(args, signal))
        : traceMcpToolCall(trace, () => tool.execute(args, signal)),
  };
}

/**
 * The agent runtime with its reply in the span of the call to the model (#173): the model, the tokens, the cost and
 * the duration, in the trace of the run's activity. A reply sums every call to the model it made, as its usage does.
 * #250: and each call of one of its tools in a span of its own, with the tool and how many results it gave. #315: and
 * the tokens of the section of the run's context.
 */
export function tracedAgentRuntime(
  runtime: AgentRuntime,
  subscriptions?: Parameters<typeof configuredSubscriptionModel>[2],
): AgentRuntime {
  return {
    readsImages: (model) => runtime.readsImages(model),
    contextWindow: (model) => runtime.contextWindow(model),
    reply: (input) => {
      // #984: counted by the model alone; the reply's attempt that sent a cut conversation, never what was cut.
      if (input.contextCut === true) recordContextCut(input.model);
      // #1043: a reply sent through the API key (`route: "api"`) is billed to the API, as the adapter sends it.
      const subscription =
        input.route === "api" ? undefined : configuredSubscriptionModel(input.model, input.workspaceId, subscriptions);
      return traceModelCall(
        input.model,
        (timing) =>
          runtime.reply({
            ...input,
            tools: input.tools?.map(tracedTool),
            onModelTiming: (event) => {
              timing(event);
              input.onModelTiming?.(event);
            },
          }),
        {
          contextSectionTokens: input.contextSectionTokens,
          contextBandTokens: input.contextBandTokens,
          provider: subscription?.provider ?? "openai",
          billing: subscription ? "subscription" : "api",
        },
      );
    },
  };
}
