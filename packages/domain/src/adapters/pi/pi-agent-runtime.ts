import { Agent } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, createModels, type UserMessage } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { type AgentReply, type AgentRuntime, AgentRuntimeError } from "../../ports/agent-runtime.ts";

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

const userMessage = (text: string): UserMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 0,
});

/** The agent runtime on pi, with OpenAI as the provider. No tool is registered (#18). */
export function createPiAgentRuntime(options: PiAgentRuntimeOptions): AgentRuntime {
  const models = createModels();
  models.setProvider(openaiProvider());

  return {
    async reply(input): Promise<AgentReply> {
      const listed = models.getModel("openai", input.model);
      if (!listed) throw new AgentRuntimeError("The model is not offered by the provider", { retryable: false });
      const model = options.baseUrl === undefined ? listed : { ...listed, baseUrl: options.baseUrl };

      const agent = new Agent({
        initialState: { systemPrompt: input.systemPrompt, model, tools: [] },
        streamFn: models.streamSimple.bind(models),
        getApiKey: () => options.apiKey,
      });
      const assistants: AssistantMessage[] = [];
      const unsubscribe = agent.subscribe((event) => {
        if (event.type === "message_end" && event.message.role === "assistant") assistants.push(event.message);
      });
      const abort = () => agent.abort();
      input.signal.addEventListener("abort", abort, { once: true });
      try {
        if (input.signal.aborted) throw new AgentRuntimeError("Aborted before the call", { retryable: true });
        // prompt() does not reject on a model error nor on an abort: it resolves, and the outcome is in the last
        // message (spike #7).
        await agent.prompt(input.messages.map(userMessage));
      } finally {
        input.signal.removeEventListener("abort", abort);
        unsubscribe();
      }

      const last = assistants.at(-1);
      // After an abort pi may report "error" rather than "aborted"; the caller tells a cancellation by its signal.
      if (input.signal.aborted) throw new AgentRuntimeError("The call to the model was aborted", { retryable: true });
      if (!last) throw new AgentRuntimeError("The model produced no reply", { retryable: true });
      if (last.stopReason === "error" || last.stopReason === "aborted") throw failureOf(last);

      const sum = (pick: (message: AssistantMessage) => number) =>
        assistants.reduce((total, message) => total + pick(message), 0);
      return {
        text: textOf(last),
        usage: {
          inputTokens: sum((message) => message.usage.input),
          outputTokens: sum((message) => message.usage.output),
          cacheReadTokens: sum((message) => message.usage.cacheRead),
          cacheWriteTokens: sum((message) => message.usage.cacheWrite),
          totalTokens: sum((message) => message.usage.totalTokens),
          costUsd: sum((message) => message.usage.cost.total),
        },
      };
    },
  };
}
