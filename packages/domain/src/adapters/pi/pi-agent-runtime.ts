import { Agent, type AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, createModels, Type, type UserMessage } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
  type AgentReply,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentTool,
  type AgentUsage,
} from "../../ports/agent-runtime.ts";

// #18: the only place that imports pi (@earendil-works/*), pinned at 1.1.0. The catalog comes from createModels()
// with the provider registered on it; the loose getModel and streamSimple of pi-ai/compat are not used.

type PiAgentRuntimeOptions = {
  apiKey: string;
  /** Where the provider is; only tests change it, to a fake of OpenAI on the network. */
  baseUrl?: string | undefined;
};

/** The status pi writes into the message of a failed call: "OpenAI API error (401): …". */
const STATUS_IN_MESSAGE = /API error \((\d{3})\)/;

// A refusal of the request comes back the same on every try; 408 and 429 are about timing, not the request.
const isRetryable = (status: number | undefined) =>
  status === undefined || status === 408 || status === 429 || status >= 500;

function failureOf(message: AssistantMessage): AgentRuntimeError {
  const match = STATUS_IN_MESSAGE.exec(message.errorMessage ?? "");
  const status = match?.[1] === undefined ? undefined : Number(match[1]);
  // ADR-0014: the provider's answer may echo the conversation, so only the status crosses into the error.
  const detail = status === undefined ? "without an HTTP status" : `with status ${status}`;
  return new AgentRuntimeError(`The call to the model failed ${detail}`, { retryable: isRetryable(status), status });
}

const textOf = (message: AssistantMessage) =>
  message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

const usageOf = (message: AssistantMessage): AgentUsage => ({
  inputTokens: message.usage.input,
  outputTokens: message.usage.output,
  cacheReadTokens: message.usage.cacheRead,
  cacheWriteTokens: message.usage.cacheWrite,
  totalTokens: message.usage.totalTokens,
  costUsd: message.usage.cost.total,
});

const userMessage = (text: string): UserMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 0,
});

/**
 * #250: our tool as pi's, its arguments an object of strings, required unless optional (#319); #384, or the JSON Schema
 * of an operation of a Tool, which pi checks the model's arguments against before the call. A tool that throws gives
 * the model an error result with a fixed text: the error's message may quote what the tool read, and the reply goes on
 * without it.
 */
function piToolOf(tool: AgentTool, fallback: AbortSignal): PiTool {
  const run = async (params: unknown, signal: AbortSignal | undefined) => {
    const given = typeof params === "object" && params !== null ? params : {};
    try {
      const output =
        "inputSchema" in tool
          ? await tool.execute({ ...given }, signal ?? fallback)
          : // pi validated the arguments against the schema: an object of strings.
            await tool.execute(
              Object.fromEntries(Object.entries(given).map(([name, value]) => [name, String(value)])),
              signal ?? fallback,
            );
      return { content: [{ type: "text" as const, text: output.content }], details: undefined };
    } catch {
      return { content: [{ type: "text" as const, text: "The tool failed." }], details: undefined, isError: true };
    }
  };
  const parameters =
    "inputSchema" in tool
      ? // The server's JSON Schema as it is: TypeBox's schemas are JSON Schema, and pi checks against it.
        Type.Unsafe<Record<string, unknown>>(tool.inputSchema)
      : Type.Object(
          Object.fromEntries(
            Object.entries(tool.parameters).map(([name, parameter]) => {
              const text = Type.String({ description: parameter.description });
              return [name, parameter.optional ? Type.Optional(text) : text];
            }),
          ),
        );
  return {
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters,
    execute: (_toolCallId, params, signal) => run(params, signal),
  };
}

/** The agent runtime on pi, with OpenAI as the provider, and the run's tools registered (#250). */
export function createPiAgentRuntime(options: PiAgentRuntimeOptions): AgentRuntime {
  const models = createModels();
  models.setProvider(openaiProvider());

  return {
    async reply(input): Promise<AgentReply> {
      const listed = models.getModel("openai", input.model);
      if (!listed) throw new AgentRuntimeError("The model is not offered by the provider", { retryable: false });
      const model = options.baseUrl === undefined ? listed : { ...listed, baseUrl: options.baseUrl };

      let stopped = false;
      // ADR-0036: pi runs a call's tools before its finishTurn, so a call that asks for tools is counted as its first
      // tool is prepared, and the run's answer decides whether any of them runs; finishTurn does not count it again.
      const heard = new Map<AssistantMessage, boolean>();
      const hear = (message: AssistantMessage): boolean => {
        const known = heard.get(message);
        if (known !== undefined) return known;
        const mayGoOn = input.afterModelCall(usageOf(message));
        heard.set(message, mayGoOn);
        return mayGoOn;
      };
      const agent = new Agent({
        initialState: {
          systemPrompt: input.systemPrompt,
          model,
          tools: (input.tools ?? []).map((tool) => piToolOf(tool, input.signal)),
        },
        streamFn: models.streamSimple.bind(models),
        getApiKey: () => options.apiKey,
        beforeToolCall: async ({ assistantMessage }) =>
          hear(assistantMessage) ? undefined : { block: true, reason: "The run reached its limit.", terminate: true },
        // #20: each call to the model ends here, a failed one too, before pi makes the next. A no from the run, while
        // the agent still has tool results to answer, ends the loop without that call.
        finishTurn: (turn) => {
          const counted = heard.has(turn.message);
          const mayGoOn = hear(turn.message) && (!counted || input.mayCallModelAgain());
          if (mayGoOn || turn.toolResults.length === 0) return undefined;
          stopped = true;
          return { action: "end" };
        },
      });
      const assistants: AssistantMessage[] = [];
      // #37: what the call in progress wrote so far, kept from the stream as it comes; an abort ends the reply with
      // it. As the final text is the last call's, so is the partial one.
      let written = "";
      const unsubscribe = agent.subscribe((event) => {
        input.onProgress();
        if (event.type === "message_start" && event.message.role === "assistant") written = "";
        if (event.type === "message_update" && event.message.role === "assistant") written = textOf(event.message);
        if (event.type === "message_end" && event.message.role === "assistant") assistants.push(event.message);
      });
      const abort = () => agent.abort();
      input.signal.addEventListener("abort", abort, { once: true });
      try {
        if (input.signal.aborted) return { kind: "aborted", text: "" };
        // prompt() does not reject on a model error nor on an abort: it resolves, and the outcome is in the last
        // message (spike #7).
        await agent.prompt(input.messages.map(userMessage));
      } finally {
        input.signal.removeEventListener("abort", abort);
        unsubscribe();
      }

      const last = assistants.at(-1);
      // After an abort pi may report "error" rather than "aborted"; the signal tells a cancellation (spike #7).
      if (input.signal.aborted) return { kind: "aborted", text: written };
      if (!last) throw new AgentRuntimeError("The model produced no reply", { retryable: true });
      if (last.stopReason === "error" || last.stopReason === "aborted") throw failureOf(last);

      const usage = assistants.map(usageOf).reduce((total, call) => ({
        inputTokens: total.inputTokens + call.inputTokens,
        outputTokens: total.outputTokens + call.outputTokens,
        cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
        cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
        totalTokens: total.totalTokens + call.totalTokens,
        costUsd: total.costUsd + call.costUsd,
      }));
      return stopped ? { kind: "stopped", usage } : { kind: "finished", text: textOf(last), usage };
    },
  };
}
