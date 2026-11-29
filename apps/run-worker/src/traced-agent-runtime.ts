import {
  type AgentRuntime,
  type AgentTool,
  catalogModel,
  configuredSubscriptionModel,
  MODEL_PRICES_VERSION,
} from "@agora/domain";
import { recordContextCut, recordToolsLoaded, traceMcpToolCall, traceModelCall, traceToolCall } from "@agora/telemetry";

/** #250: a tool whose every call runs in a span of its own; #384: an operation of a Tool in the span of its kind. */
function tracedTool(tool: AgentTool): AgentTool {
  if (!("inputSchema" in tool)) {
    return {
      ...tool,
      execute: (args: Record<string, string>, signal: AbortSignal) =>
        traceToolCall(tool.name, () => tool.execute(args, signal)),
    };
  }
  const { trace, whenUndeclared } = tool;
  return {
    ...tool,
    // #1404 (ADR-0167): a deferred operation called by its name is a search of it by `select:`, measured as one.
    ...(whenUndeclared !== undefined && {
      whenUndeclared: () => traceToolCall("find_operations", whenUndeclared),
    }),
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
 * the tokens of the section of the run's context. #1403: and how many deferred tools it loaded, when it had any.
 */
export function tracedAgentRuntime(
  runtime: AgentRuntime,
  subscriptions?: Parameters<typeof configuredSubscriptionModel>[1],
  /** #1225 (ADR-0141): whether the runtime sends the catalog's models through the LLM gateway. */
  routing: { gateway: boolean } = { gateway: false },
): AgentRuntime {
  return {
    readsImages: (model) => runtime.readsImages(model),
    contextWindow: (model) => runtime.contextWindow(model),
    reply: (input) => {
      // #984: counted by the model alone; the reply's attempt that sent a cut conversation, never what was cut.
      if (input.contextCut === true) recordContextCut(input.model);
      const subscription = configuredSubscriptionModel(input, subscriptions);
      // #1225: the runtime's own rule: the catalog goes through the gateway when there is one; a model outside it, as
      // a Run that began on a model since retired (#1309), goes to OpenAI directly.
      const catalog = catalogModel(input.model);
      const throughGateway = !subscription && routing.gateway && catalog !== undefined;
      // #1403 (ADR-0167), the orchestrator's decision on the issue: one measure per attempt of generation that ends without
      // a pause, none loaded included; the resume starts from what the paused transcript loaded. So a retried attempt
      // measures again, and a Run stopped while it waits for an approval is not measured. No deferred tools, no measure.
      const mayLoad = input.tools?.some((tool) => tool.deferred) === true;
      let loaded = input.resume?.transcript.loaded?.length ?? 0;
      const measure = () => {
        if (mayLoad) recordToolsLoaded(input.model, loaded);
      };
      return traceModelCall(
        input.model,
        (timing) =>
          runtime
            .reply({
              ...input,
              tools: input.tools?.map(tracedTool),
              onModelTiming: (event) => {
                timing(event);
                input.onModelTiming?.(event);
              },
              ...(mayLoad && {
                onToolsLoaded: (count: number) => {
                  loaded += count;
                  input.onToolsLoaded?.(count);
                },
              }),
            })
            .then(
              (reply) => {
                if (reply.kind !== "paused") measure();
                return reply;
              },
              (error: unknown) => {
                measure();
                throw error;
              },
            ),
        {
          contextSectionTokens: input.contextSectionTokens,
          contextBandTokens: input.contextBandTokens,
          provider: subscription?.provider ?? catalog?.provider ?? "openai",
          billing: subscription ? "subscription" : "api",
          route: throughGateway ? "gateway" : "direct",
          priceVersion: MODEL_PRICES_VERSION,
        },
      );
    },
  };
}
