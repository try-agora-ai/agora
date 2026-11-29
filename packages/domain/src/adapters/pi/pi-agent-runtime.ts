import { Agent, type AgentMessage, type AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, clampThinkingLevel, createModels, Type, type UserMessage } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
  type AgentReply,
  type AgentRuntime,
  AgentRuntimeError,
  type AgentRuntimeFailureReason,
  type AgentRuntimeInput,
  type AgentTool,
  type AgentToolOutput,
  type AgentTranscript,
  type AgentUsage,
  type BillingPath,
} from "../../ports/agent-runtime.ts";
import { type GatewayOptions, gatewayModelNames } from "../llm-gateway/gateway-models.ts";
import { catalogModel, catalogModelIds, isOfferedModel } from "../llm-gateway/model-catalog.ts";
import {
  assertModelPrices,
  costOfCall,
  MODEL_PRICES_VERSION,
  type ModelPrice,
  modelPrice,
} from "../llm-gateway/model-prices.ts";
import { SubscriptionCredentials, type SubscriptionCredentialsOptions } from "./subscription-credentials.ts";
import { configuredSubscriptionModel, subscriptionModel, subscriptionModelIds } from "./subscription-models.ts";
import { subscriptionProviders } from "./subscription-providers.ts";

// #18: the adapter that imports pi (@earendil-works/*), pinned at 1.1.0. The catalog comes from createModels()
// with the provider registered on it; the loose getModel and streamSimple of pi-ai/compat are not used.

type PiAgentRuntimeOptions = {
  apiKey: string;
  onRefresh?: SubscriptionCredentialsOptions["onRefresh"];
  subscriptions?: SubscriptionCredentialsOptions | undefined;
  /** Where the provider is; only tests change it, to a fake of OpenAI on the network. */
  baseUrl?: string | undefined;
  /**
   * #1225 (ADR-0141): the LLM gateway the catalog's models go through, with its own key; the provider keys stay in the
   * gateway. Without it, OpenAI's models go to OpenAI with `apiKey`, and other providers' are unavailable.
   */
  gateway?: GatewayOptions | undefined;
  /**
   * #1313: the models the service calls besides the catalog's and the subscriptions' (its judge, its notes): each must
   * have a price, or the runtime is not created.
   */
  models?: string[] | undefined;
};

/**
 * #1225: the catalog's models pi 1.1.0 does not list yet, each run as the model of the same provider and family it
 * names: its transport, context window and output limit, with the catalog's id. Conservative on purpose: the documented
 * windows are larger, and a larger window costs more per run.
 */
const STAND_INS: Record<string, string> = {
  "gpt-6.2-astra": "gpt-6-astra",
  "gpt-6.2-sol": "gpt-6.1-sol",
  "gpt-6.1-terra": "gpt-6.1-sol",
  "claude-fable-5-2": "claude-fable-5-1",
};

/**
 * #1225 (ADR-0141): where each of pi's APIs reaches the gateway: the OpenAI and Chat Completions clients add their
 * operation to `/v1`, Anthropic's adds `/v1/messages` to the root.
 */
const GATEWAY_PATH: Partial<Record<string, string>> = {
  "openai-responses": "/v1",
  "openai-completions": "/v1",
  "anthropic-messages": "",
};

/**
 * #1225 (ADR-0141, ADR-0014): sent with every call through the gateway. The gateway's own policy already keeps no
 * content; `false` always applies there (Antirion's `x-antirion-log-content`), so a policy changed by mistake does not
 * start logging the conversation.
 */
const NO_CONTENT_LOG = { "x-antirion-log-content": "false" };

/** #1225: how long the runtime trusts the gateway's list of Models before asking again. */
const GATEWAY_LIST_TTL_MS = 30_000;

/** #1225: the header with which the gateway says an error is the provider's, with the provider's status. */
const UPSTREAM_STATUS = "x-antirion-upstream-status";

/** The status pi writes into the message of a failed call: "OpenAI API error (401): …". */
const STATUS_IN_MESSAGE = /API error \((\d{3})\)/;

// A refusal of the request comes back the same on every try; 408 and 429 are about timing, not the request.
const isRetryable = (status: number | undefined) =>
  status === undefined || status === 408 || status === 429 || status >= 500;

/**
 * The fixed phrases pi opens its own auth errors with (pi-ai 1.1.0, `auth/resolve.js`), before any call to the
 * provider: a credential that cannot be read, stored, refreshed or turned into auth. Only the reason is new; the run's
 * outcome stays as it was (QA in staging, 2026-11-13: every subscription run read as "model refused", with no why).
 */
const AUTH_FAILURES: Array<[RegExp, AgentRuntimeFailureReason]> = [
  // Our store hides the provider's answer to a refused refresh behind its own phrase (ADR-0014); pi wraps it in its
  // "modify" failure, so this goes first (review of #1068: a revoked refresh token is not the volume failing).
  [/^Credential store modify failed\b.*: The subscription credential could not be renewed$/, "oauth_refresh"],
  [/^Credential store read failed\b/, "credential_read"],
  [/^Credential store modify failed\b/, "credential_store"],
  [/^OAuth refresh (?:failed|returned)\b/, "oauth_refresh"],
  [/^OAuth auth derivation failed\b/, "oauth_auth"],
  [/^API key auth failed\b/, "api_key_auth"],
  [/^Provider is not configured\b/, "not_configured"],
];

/**
 * #1225 (ADR-0141): what the last answer of the gateway said of a failed call: its status, and whether the error is the
 * provider's (with the provider's status) or the gateway's own. No answer at all is the gateway being down.
 */
type GatewayAnswer = { status: number; upstreamStatus: number | undefined } | "no_answer";

function gatewayFailureOf(answer: GatewayAnswer | undefined): AgentRuntimeError {
  if (answer === undefined || answer === "no_answer") {
    return new AgentRuntimeError("The call to the model failed at the LLM gateway without an HTTP status", {
      retryable: true,
      failedAt: "gateway",
    });
  }
  if (answer.upstreamStatus !== undefined) {
    return new AgentRuntimeError(`The call to the model failed with status ${answer.upstreamStatus}`, {
      retryable: isRetryable(answer.upstreamStatus),
      status: answer.upstreamStatus,
      failedAt: "provider",
    });
  }
  return new AgentRuntimeError(`The call to the model failed at the LLM gateway with status ${answer.status}`, {
    retryable: isRetryable(answer.status),
    status: answer.status,
    failedAt: "gateway",
  });
}

function failureOf(
  message: AssistantMessage,
  responseStatus: number | undefined,
  quotaExhausted: boolean,
  failedAt?: "provider",
): AgentRuntimeError {
  const said = String(message.errorMessage ?? "");
  const match = STATUS_IN_MESSAGE.exec(said);
  const status = responseStatus ?? (match?.[1] === undefined ? undefined : Number(match[1]));
  // ADR-0014: the provider's answer may echo the conversation, so only the status and a closed reason cross into it.
  const reason = status === undefined ? AUTH_FAILURES.find(([phrase]) => phrase.test(said))?.[1] : undefined;
  const detail = status === undefined ? "without an HTTP status" : `with status ${status}`;
  return new AgentRuntimeError(`The call to the model failed ${detail}`, {
    retryable: isRetryable(status) && !/OAuth|[Cc]redential/.test(said) && !quotaExhausted,
    status,
    reason,
    failedAt,
  });
}

const textOf = (message: AssistantMessage) =>
  message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

const asksForTools = (message: AssistantMessage) => message.content.some((block) => block.type === "toolCall");

/**
 * #1313: a call's usage, priced by our table, not by pi's (`message.usage.cost`): a pi update does not change what a run
 * costs, and a stand-in is priced as itself.
 */
const usageOf = (message: AssistantMessage, price: ModelPrice, billingPath: BillingPath): AgentUsage => ({
  inputTokens: message.usage.input,
  // pi's `output` already counts the reasoning tokens, its `reasoning` a part of them (#1302).
  outputTokens: message.usage.output,
  ...(message.usage.reasoning !== undefined && { reasoningTokens: message.usage.reasoning }),
  cacheReadTokens: message.usage.cacheRead,
  cacheWriteTokens: message.usage.cacheWrite,
  totalTokens: message.usage.totalTokens,
  costUsd: costOfCall(price, message.usage),
  billingPath,
  priceVersion: MODEL_PRICES_VERSION,
});

/** #386: what the model reads for a second write in one batch; it may ask for it again once the first is decided. */
const ONE_ACTION_AT_A_TIME =
  "Only one action at a time: this one was not asked for. Ask for it again once the first one is decided.";

/**
 * #1121: what the model reads after the steers when they came after a call that wrote the reply: that reply stands, and
 * what it writes next follows it in the same message, so it answers the steers without writing the reply again.
 */
const STEERED_AFTER_REPLY =
  "Your reply above will be posted as you wrote it, and what you write now will follow it in the same message. " +
  "Answer the new messages with only what they add or change; do not write your reply again.";

/**
 * #1113 (ADR-0136): after a decline with a reason, the model may not end the reply with only text. The runtime's own
 * tool is the way to say it cannot follow the reason: what it writes is the reply.
 */
const CANNOT_FOLLOW = "cannot_follow_reason";
/** #1113: the calls to the model that must adapt before the reply goes on as usual, within the run's limits. */
const FORCED_CALLS = 3;
/**
 * #1113: the provider's ways of requiring a tool call: any tool, or the one named. pi 1.1.0 types `toolChoice` as
 * "auto" | "none", but its OpenAI, Codex and Anthropic transports send the value to the provider as it is
 * (`tool_choice`); another API is not forced.
 */
const TOOL_CHOICE: Partial<Record<string, { required: string; named: (name: string) => unknown }>> = {
  "openai-responses": { required: "required", named: (name) => ({ type: "function", name }) },
  "openai-codex-responses": { required: "required", named: (name) => ({ type: "function", name }) },
  "anthropic-messages": { required: "any", named: (name) => ({ type: "tool", name }) },
};
const mustAdapt = (tool: string) =>
  `Not done: the person declined your last action with a reason. Call ${tool} again with the change their reason ` +
  `asks for, or call ${CANNOT_FOLLOW} to tell them why you cannot.`;
const UNCHANGED =
  "Not asked for: this is the declined action, unchanged. Change it as their reason says, or say why you cannot.";
const notYet = (tool: string) =>
  `Not available yet: first call ${tool} again with the change the person's reason asks for.`;
const RESTATES =
  "Not done: `blocker` has to say what, other than the decline itself, stops you from making the change their reason " +
  "asks for. If nothing does, call the tool again with that change.";

/** #1113: the options of a call to the model, with the provider's `tool_choice` when `choice` is given. */
function withToolChoice<T extends object>(options: T, choice: unknown): T {
  return choice === undefined ? options : Object.assign({}, options, { toolChoice: choice });
}

/** #1113: the words of a text, lowercased, in any script. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** #1113: the decline itself given as what stops the model (staging: "because you declined"), in English or Portuguese. */
const CITES_DECLINE = /\bdeclin|\breject|\brefus|\brecus|\brejeit|\bnegou\b|\bvetou\b/i;
/** #1113: words that say nothing of what stops the model, in English or Portuguese. */
const FILLER = new Set(
  (
    "a an the to of in on at for and or but so as is are was were be been it its this that these those i you he she we " +
    "they me my your their them our us said says asked asks told tells wants want use used using instead person people " +
    "o os um uma uns umas de do da dos das em no na nos nas para por pelo pela e ou mas que eu você voce ele ela nós " +
    "nos eles elas meu minha seu sua disse pediu quer usar use usou vez lugar pessoa"
  ).split(" "),
);

/**
 * #1113 (ADR-0136): whether what the model gives as stopping it only restates the decline: it cites the decline, or
 * says nothing but the reason's words and filler. A heuristic of words, not of meaning.
 */
function restatesDecline(blocker: string, reason: string | undefined): boolean {
  if (CITES_DECLINE.test(blocker)) return true;
  const said = new Set(wordsOf(reason ?? ""));
  return wordsOf(blocker).every((word) => said.has(word) || FILLER.has(word));
}

/** #1113: a JSON value written with its keys in order, so two calls with the same arguments compare equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    typeof each === "object" && each !== null && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => a.localeCompare(b)))
      : each,
  );

/** #1113: whether a call to the model asked for the tool `name`. */
const asksFor = (message: AssistantMessage, name: string): boolean =>
  message.content.some((block) => block.type === "toolCall" && block.name === name);

/** #1113: the name of the tool a paused reply paused on. */
function pausedToolOf(transcript: AgentTranscript): string | undefined {
  for (const message of transcript.messages.filter(isAgentMessage)) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (block.type === "toolCall" && block.id === transcript.pausedCallId) return block.name;
    }
  }
  return undefined;
}

/** #1113: a field of a call of `cannot_follow_reason`, trimmed; empty when it says nothing. */
const fieldOf = (args: unknown, field: "reply" | "blocker"): string => {
  if (typeof args !== "object" || args === null || !(field in args)) return "";
  const value: unknown = Reflect.get(args, field);
  return typeof value === "string" ? value.trim() : "";
};
const replyOf = (args: unknown): string => fieldOf(args, "reply");

const EMPTY_REPLY = "Not done: your reply is empty. Write why you cannot follow their reason.";
const ALREADY_CHOSEN = "Not done: you already answered their reason with another call of this batch.";

/** #1113: the runtime's tool to say why the reason cannot be followed; `onReply` hears what to post. */
function cannotFollowTool(onReply: (text: string) => void): PiTool {
  return {
    name: CANNOT_FOLLOW,
    label: CANNOT_FOLLOW,
    description:
      "Use only when a person declined your action with a reason you cannot follow, after calling the tool again with " +
      "their change was not possible. Your reply to the Room is posted as you write it, and the action is not asked " +
      "for again.",
    parameters: Type.Object({
      blocker: Type.String({
        description:
          "What, other than the decline itself, stops you from making the change their reason asks for: for example, " +
          "the tool has no such option, or the value they gave does not exist.",
      }),
      reply: Type.String({
        description: "Your reply to the Room: that you will not ask for the action again, and why.",
      }),
    }),
    execute: async (_toolCallId, params) => {
      onReply(replyOf(params));
      return {
        content: [{ type: "text" as const, text: "Your reply will be posted as you wrote it." }],
        details: undefined,
      };
    },
  };
}

/** #386: a message of pi's, as the runtime wrote it in a paused reply's transcript and it came back through JSON. */
const isAgentMessage = (value: unknown): value is AgentMessage =>
  typeof value === "object" && value !== null && "role" in value && typeof value.role === "string";

/**
 * #386: the conversation of a paused reply, to go on from, with `result` in place of what stood for the result of the
 * call it paused on. The system messages are left out: the reply that goes on has its own instructions and tools.
 */
function resumedMessages(transcript: AgentTranscript, result: string, contextSuffix: string | undefined) {
  const messages: AgentMessage[] = transcript.messages
    .filter(isAgentMessage)
    .filter((message) => message.role !== "system")
    .map((message) =>
      message.role === "toolResult" && message.toolCallId === transcript.pausedCallId
        ? { ...message, content: [{ type: "text", text: result }], isError: false }
        : message,
    );
  let contextSuffixIndex = transcript.contextSuffixIndex;
  if (contextSuffix) {
    if (contextSuffixIndex !== undefined && messages[contextSuffixIndex]?.role === "user") {
      messages[contextSuffixIndex] = userMessage(contextSuffix);
    } else {
      // #1028: old approvals kept D only in system text, outside the persisted transcript. Insert it after C,
      // before the assistant's tool call, preserving the adjacency of the call and its result (ADR-0069).
      contextSuffixIndex = messages.findLastIndex((message) => message.role === "user") + 1;
      messages.splice(contextSuffixIndex, 0, userMessage(contextSuffix));
    }
  }
  return { messages, contextSuffixIndex };
}

const userMessage = (text: string): UserMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 0,
});

/** #709 (c2b): a file's text in the context, its tags made inert in it, so the first closing tag ends it. */
const ATTACHMENT_TEXT = /<attachment name=("(?:[^"\\]|\\.)*")(?: cut="true")?>\n[\s\S]*?\n<\/attachment>/g;

/**
 * #709 (c2b), review B1: a paused reply's transcript goes back to the workflow, into Temporal's history and its limit
 * of payload: each file's text becomes a tag with its name, and each image, which its tag in the text already names, a
 * line saying it is not kept.
 */
function withoutFiles(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role !== "user" || typeof message.content === "string") return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "text"
          ? { ...part, text: part.text.replace(ATTACHMENT_TEXT, '<attachment name=$1 omitted="after a pause" />') }
          : { type: "text" as const, text: "[An image sent with this message is not kept after a pause]" },
      ),
    };
  });
}

/**
 * #709 (c2b): the conversation as pi's messages, the request last with the images of its files when the model reads
 * images; a model that does not is told each image's name, so it does not answer as if there were none.
 */
function promptOf(
  messages: string[],
  images: NonNullable<AgentRuntimeInput["images"]>,
  modelInput: readonly string[],
): UserMessage[] {
  const parts = images.map((image) =>
    modelInput.includes("image")
      ? { type: "image" as const, data: image.data, mimeType: image.mediaType }
      : { type: "text" as const, text: `[${image.name} is an image; this model cannot see images]` },
  );
  return messages.map((text, index) =>
    index === messages.length - 1
      ? { role: "user", content: [{ type: "text", text }, ...parts], timestamp: 0 }
      : userMessage(text),
  );
}

/**
 * #250: our tool as pi's, its arguments an object of strings, required unless optional (#319); #384, or the JSON Schema
 * of an operation of a Tool, which pi checks the model's arguments against before the call. A tool that throws gives
 * the model an error result with a fixed text: the error's message may quote what the tool read, and the reply goes on
 * without it.
 */
function piToolOf(
  tool: AgentTool,
  fallback: AbortSignal,
  onPaused: (toolCallId: string) => void,
  onLoad: (names: string[]) => void,
): PiTool {
  const run = async (toolCallId: string, params: unknown, signal: AbortSignal | undefined) => {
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
      // #386: a write that asked for an approval: the reply pauses on this call once its batch ends.
      if ("inputSchema" in tool && tool.write && output.outcome === "needs_approval") onPaused(toolCallId);
      // #1403 (ADR-0167): the deferred tools this result loads, declared from the next call on.
      if (output.load !== undefined && output.load.length > 0) onLoad(output.load);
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
    execute: (toolCallId, params, signal) => run(toolCallId, params, signal),
  };
}

/** The agent runtime on pi, with OpenAI as the provider, and the run's tools registered (#250). */
export function createPiAgentRuntime(options: PiAgentRuntimeOptions): AgentRuntime {
  // #1313: a service does not start with a model it may call and cannot price.
  assertModelPrices([...catalogModelIds(), ...subscriptionModelIds(), ...(options.models ?? [])]);
  const models = createModels({
    ...(options.subscriptions && {
      credentials: new SubscriptionCredentials({ ...options.subscriptions, onRefresh: options.onRefresh }),
    }),
  });
  models.setProvider(openaiProvider());
  models.setProvider(deepseekProvider());
  const { codex: codexProvider, anthropic } = subscriptionProviders();
  models.setProvider(codexProvider);
  models.setProvider(anthropic);

  // ADR-0076: Codex changes the transport of OpenAI's model, so both paths use the same capabilities. #1225: a model of
  // the catalog newer than pi runs as its stand-in, with its own id.
  const listedModel = (id: string, provider = catalogModel(id)?.provider ?? "openai") => {
    const piProvider = provider === "openai-codex" ? "openai" : provider;
    const listed = models.getModel(piProvider, id);
    const standIn = STAND_INS[id];
    if (listed || standIn === undefined) return listed;
    const like = models.getModel(piProvider, standIn);
    return like && { ...like, id, name: catalogModel(id)?.name ?? id };
  };

  // #1225 (review): which Models the gateway has, asked at most every GATEWAY_LIST_TTL_MS. A model it does not list yet
  // is not sent to it: an agent that already uses it keeps running while the founder creates its Model.
  let gatewayList: { names: Set<string> | null; at: number } | undefined;
  const gatewayNames = async (gateway: GatewayOptions) => {
    const now = performance.now();
    if (gatewayList === undefined || now - gatewayList.at > GATEWAY_LIST_TTL_MS) {
      gatewayList = { names: await gatewayModelNames(gateway), at: now };
    }
    return gatewayList.names;
  };

  return {
    readsImages: (model) => listedModel(model, subscriptionModel(model)?.provider)?.input.includes("image") === true,
    contextWindow: (model) => listedModel(model, subscriptionModel(model)?.provider)?.contextWindow,
    async reply(input): Promise<AgentReply> {
      const candidate = subscriptionModel(input.model);
      const subscription = configuredSubscriptionModel(input, options.subscriptions);
      const listed = listedModel(input.model, subscription?.provider);
      if (!listed && candidate) {
        throw new AgentRuntimeError("The model is unavailable", { retryable: false, unavailable: true });
      }
      const codex = subscription?.provider === "openai-codex";
      if (!listed) throw new AgentRuntimeError("The model is not offered by the provider", { retryable: false });
      // #1313: a model outside the catalog and the subscriptions has no price, and is not called.
      const price = modelPrice(input.model);
      if (!price) throw new AgentRuntimeError("The model is unavailable", { retryable: false, unavailable: true });
      const billingPath: BillingPath = subscription ? "subscription" : "api";
      // #1225 (ADR-0141): a catalog model by API key goes through the gateway when there is one; a model outside the
      // catalog (a Run that began on a model since retired, #1309), and every model without a gateway, goes to OpenAI
      // directly. Only OpenAI has a key here.
      const offered = !subscription && isOfferedModel(input.model) ? options.gateway : undefined;
      // A gateway that did not answer its list is still where the model goes: the run fails as the gateway's.
      const names = offered && (await gatewayNames(offered));
      const gateway = offered && (names === null || names?.has(input.model)) ? offered : undefined;
      const gatewayPath = GATEWAY_PATH[listed.api];
      if (!subscription && !gateway && listed.provider !== "openai") {
        throw new AgentRuntimeError("The model is unavailable", { retryable: false, unavailable: true });
      }
      if (gateway && gatewayPath === undefined) {
        throw new AgentRuntimeError("The model is unavailable", { retryable: false, unavailable: true });
      }
      // ADR-0076: pi lists standard Codex under OpenAI; only its transport and endpoint change for OAuth.
      const model = {
        ...listed,
        ...(codex && {
          provider: "openai-codex",
          api: "openai-codex-responses" as const,
          baseUrl: codexProvider.baseUrl ?? listed.baseUrl,
        }),
        ...(!gateway && options.baseUrl && { baseUrl: options.baseUrl }),
        ...(gateway && {
          baseUrl: `${gateway.url.replace(/\/+$/, "")}${gatewayPath}`,
          headers: { ...listed.headers, ...NO_CONTENT_LOG },
        }),
      };

      let responseStatus: number | undefined;
      let quotaExhausted = false;
      let gatewayAnswer: GatewayAnswer | undefined;
      let stopped = false;
      // #386 (P4): the call a write paused the reply on, and, by call to the model, whether its batch has a write.
      let pausedCallId: string | undefined;
      const batchWrites = new Set<AssistantMessage>();
      const writes = new Set(
        (input.tools ?? []).flatMap((tool) => ("inputSchema" in tool && tool.write ? [tool.name] : [])),
      );
      // #1403 (ADR-0167): the deferred tools, declared only once a result loads them, and only by adding: what is
      // loaded stays for the rest of the Run, so the provider's cached prefix survives. A resume declares from its first
      // call what was loaded before the pause; `toLoad` holds what the last step loaded, until the next call.
      const deferred = new Map((input.tools ?? []).flatMap((tool) => (tool.deferred ? [[tool.name, tool]] : [])));
      const loadedBefore = [...new Set(input.resume?.transcript.loaded ?? [])];
      const loaded = loadedBefore.filter((name) => deferred.has(name));
      const toLoad = new Set<string>();
      const piTool = (tool: AgentTool) =>
        piToolOf(
          tool,
          input.signal,
          (toolCallId) => {
            pausedCallId = toolCallId;
          },
          (names) => {
            for (const name of names) if (deferred.has(name) && !loaded.includes(name)) toLoad.add(name);
          },
        );
      // #1404 (ADR-0167): pi answers a call of a tool it was not given as unknown, before any hook. For a deferred tool
      // called by its exact name, that answer becomes the domain's (`whenUndeclared`), which loads it for the next call.
      // The result is changed in place: the same message is the transcript a pause keeps.
      const answerUndeclared = async (messages: AgentMessage[]) => {
        for (let index = messages.length - 1; index >= 0; index--) {
          const message = messages[index];
          if (message?.role !== "toolResult") break;
          const tool = deferred.get(message.toolName);
          if (!message.isError || tool?.whenUndeclared === undefined || loaded.includes(tool.name)) continue;
          const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
          if (text !== `Tool ${message.toolName} not found`) continue;
          let output: AgentToolOutput;
          try {
            output = await tool.whenUndeclared();
          } catch {
            output = { content: "The tool failed.", resultCount: 0 };
          }
          message.content = [{ type: "text", text: output.content }];
          for (const name of output.load ?? []) if (deferred.has(name) && !loaded.includes(name)) toLoad.add(name);
        }
      };
      const takeLoaded = (): string[] => {
        const names = [...toLoad];
        toLoad.clear();
        loaded.push(...names);
        if (names.length > 0) input.onToolsLoaded?.(names.length);
        return names;
      };
      // ADR-0036: pi runs a call's tools before its finishTurn, so a call that asks for tools is counted as its first
      // tool is prepared, and the run's answer decides whether any of them runs; finishTurn does not count it again.
      const heard = new Map<AssistantMessage, boolean>();
      const hear = (message: AssistantMessage): boolean => {
        const known = heard.get(message);
        if (known !== undefined) return known;
        const mayGoOn = input.afterModelCall(usageOf(message, price, billingPath));
        heard.set(message, mayGoOn);
        return mayGoOn;
      };
      const resumed =
        input.resume === undefined
          ? undefined
          : resumedMessages(input.resume.transcript, input.resume.result, input.contextSuffix);
      const contextSuffixIndex =
        resumed?.contextSuffixIndex ?? (input.contextSuffix ? input.messages.length : undefined);
      // ADR-0122: pi's contract for a steering source is never to reject; a failed read leaves the steers unread, for
      // the next step or the run's end.
      const takeSteering = async (): Promise<string[]> => {
        if (!input.takeSteering || input.signal.aborted) return [];
        try {
          return await input.takeSteering();
        } catch {
          return [];
        }
      };
      // #1121: the text of each call that would have ended the reply but went on because of a steer: it goes before the
      // last call's text, so the reply asked for is not lost to the one about the steer.
      // A paused reply brings back what it kept before the pause.
      const kept: string[] = [...(input.resume?.transcript.kept ?? [])];
      // #1113 (ADR-0136): a reply that goes on after a decline with a reason. Until the model adapts (the same tool,
      // other arguments; or why it cannot), each call requires a tool, up to FORCED_CALLS; the declined call, unchanged,
      // is refused for the whole reply. `cannotReply`, what the model said instead, is the reply.
      const adapt = input.resume?.adapt;
      const adapting = adapt !== undefined;
      const declinedTool = input.resume && adapting ? pausedToolOf(input.resume.transcript) : undefined;
      // The declined call as its Tool got it, which is how the next calls are compared (pi checks them the same way).
      const declined =
        declinedTool === undefined ? undefined : { name: declinedTool, arguments: canonical(adapt?.arguments) };
      let forcedLeft = adapting ? FORCED_CALLS : 0;
      let adapted = false;
      let callForced = false;
      // Forced calls name the declined tool, so the provider lets the model call only it. Saying why it cannot opens
      // once the model did call it without adapting (the same arguments, or ones its tool refused), not merely once a
      // call named it (a provider may ignore that); or when the attempt is impossible: the tool is not offered now, or
      // the API cannot name it.
      let callNamed = false;
      const named = declined !== undefined && (input.tools ?? []).some((tool) => tool.name === declined.name);
      let cannotOpen = !named;
      let cannotReply: string | undefined;
      // #1113: the call to the model whose batch already answered the reason; its other calls do not run.
      let answeredIn: AssistantMessage | undefined;
      const agent: Agent = new Agent({
        initialState: {
          systemPrompt: input.systemPrompt,
          model,
          // #1302: pi turns the level into each API's own field; a model that cannot reason, or not at this level, gets
          // the nearest level it can (pi's Anthropic client would send thinking to any model it is asked to).
          thinkingLevel: clampThinkingLevel(model, input.reasoningLevel ?? "off"),
          tools: [
            ...(input.tools ?? []).filter((tool) => !tool.deferred || loaded.includes(tool.name)).map(piTool),
            ...(adapting
              ? [
                  cannotFollowTool((text) => {
                    cannotReply = text;
                  }),
                ]
              : []),
          ],
          // #386: a paused reply goes on from where it stopped.
          ...(resumed !== undefined && { messages: resumed.messages }),
        },
        // #984: pi sends it as the provider's prompt cache key (OpenAI's `prompt_cache_key`).
        ...(input.sessionId !== undefined && { sessionId: input.sessionId }),
        streamFn: (...args) => {
          input.onModelTiming?.("request");
          responseStatus = undefined;
          const [model, context, settings] = args;
          const forcing = TOOL_CHOICE[model.api];
          callForced = !adapted && forcedLeft > 0 && forcing !== undefined;
          if (forcing === undefined) cannotOpen = true;
          callNamed = callForced && !cannotOpen;
          if (callForced) forcedLeft--;
          const choice =
            callNamed && declined !== undefined
              ? forcing?.named(declined.name)
              : callForced
                ? forcing?.required
                : undefined;
          const settingsWithChoice = withToolChoice({ ...settings }, choice);
          return models.streamSimple(model, context, {
            ...settingsWithChoice,
            // #761: a ceiling, never above the model's own limit.
            maxTokens: Math.min(input.maxOutputTokens ?? model.maxTokens, model.maxTokens),
            // #1225: what the gateway answered, read before pi turns it into words; the last answer is the one that
            // ended the call.
            ...(gateway && {
              fetch: async (url: string | URL | Request, init?: RequestInit) => {
                try {
                  const response = await globalThis.fetch(url, init);
                  const upstream = response.headers.get(UPSTREAM_STATUS);
                  gatewayAnswer = {
                    status: response.status,
                    upstreamStatus: upstream === null ? undefined : Number(upstream),
                  };
                  return response;
                } catch (error) {
                  gatewayAnswer = "no_answer";
                  throw error;
                }
              },
            }),
            ...(subscription && {
              maxRetries: 0,
              transport: "sse",
              // pi rewrites Codex 429s as usage-limit messages, including ordinary rate limits.
              fetch: async (url, init) => {
                const response = await globalThis.fetch(url, init);
                responseStatus = response.status;
                quotaExhausted =
                  response.status === 429 &&
                  /quota|usage.limit|usage_not_included|billing|balance|out of budget/i.test(
                    await response.clone().text(),
                  );
                return response;
              },
            }),
          });
        },
        getApiKey: () => (subscription ? undefined : (gateway?.apiKey ?? options.apiKey)),
        // ADR-0122: every steer read at a step goes to the model before its next call, not one per call.
        steeringMode: "all",
        // #1403 (ADR-0167): before the next call, the tools the last step loaded join the executable set; pi declares
        // the difference in the transcript, and pi-ai sends it in each provider's way (OpenAI's `additional_tools`,
        // Anthropic's `tool_addition`, the whole list where the provider has neither).
        prepareNextTurnWithContext: async ({ context }) => {
          await answerUndeclared(context.messages);
          const names = takeLoaded();
          if (names.length === 0) return undefined;
          const added = names.flatMap((name) => {
            const tool = deferred.get(name);
            return tool === undefined ? [] : [piTool(tool)];
          });
          return { context: { ...context, tools: [...(context.tools ?? []), ...added] } };
        },
        beforeToolCall: async ({ assistantMessage, toolCall, args }) => {
          if (!hear(assistantMessage)) return { block: true, reason: "The run reached its limit.", terminate: true };
          // #1113 (ADR-0136): once a call of the batch answered the reason, the batch's other calls do not run.
          if (answeredIn === assistantMessage) return { block: true, reason: ALREADY_CHOSEN };
          // The declined action is never asked for again unchanged, compared as its Tool would get it.
          const isDeclined = declined !== undefined && toolCall.name === declined.name;
          if (isDeclined && canonical(args) === declined.arguments) return { block: true, reason: UNCHANGED };
          const isCannot = toolCall.name === CANNOT_FOLLOW;
          if (isCannot) {
            if (!cannotOpen) return { block: true, reason: notYet(declined?.name ?? "the tool") };
            if (replyOf(args) === "") return { block: true, reason: EMPTY_REPLY };
            if (restatesDecline(fieldOf(args, "blocker"), adapt?.reason)) return { block: true, reason: RESTATES };
          }
          if (callForced && !adapted) {
            if (!isCannot && !isDeclined) return { block: true, reason: mustAdapt(declined?.name ?? "the tool") };
            adapted = true;
            answeredIn = assistantMessage;
          } else if (isCannot) answeredIn = assistantMessage;
          if (!writes.has(toolCall.name)) return undefined;
          // #386 (P4): one write a batch; the calls of a batch are prepared in order, before any of them runs.
          if (batchWrites.has(assistantMessage)) return { block: true, reason: ONE_ACTION_AT_A_TIME };
          batchWrites.add(assistantMessage);
          return undefined;
        },
        // #20: each call to the model ends here, a failed one too, before pi makes the next. A no from the run, while
        // the agent still has tool results to answer, ends the loop without that call.
        finishTurn: async (turn) => {
          const counted = heard.has(turn.message);
          // #1113: the model tried the declined tool and did not adapt, or this would have paused.
          if (declined !== undefined && asksFor(turn.message, declined.name)) cannotOpen = true;
          // #386: the batch ran its reads; the write waits for the Room, and nothing more is asked of the model.
          // #1113: so does a reply that says why the decline's reason cannot be followed.
          if (pausedCallId !== undefined || cannotReply !== undefined) {
            hear(turn.message);
            return { action: "end" };
          }
          const mayGoOn = hear(turn.message) && (!counted || input.mayCallModelAgain());
          // ADR-0122: the safe point. pi drains its steering queue right after this, also after a call that asked for
          // no tool: with a steer the reply goes on with one more call instead of ending.
          if (mayGoOn && turn.message.stopReason !== "error" && turn.message.stopReason !== "aborted") {
            const steers = await takeSteering();
            for (const steer of steers) agent.steer(userMessage(steer));
            const text = textOf(turn.message);
            if (steers.length > 0 && !asksForTools(turn.message) && text.trim() !== "") {
              kept.push(text);
              agent.steer(userMessage(STEERED_AFTER_REPLY));
            }
          }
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
        if (event.type === "message_update" && event.message.role === "assistant") {
          written = textOf(event.message);
          const delta = event.assistantMessageEvent;
          if (
            (delta.type === "text_delta" || delta.type === "thinking_delta" || delta.type === "toolcall_delta") &&
            delta.delta.length > 0
          )
            input.onModelTiming?.("token");
        }
        if (event.type === "message_end" && event.message.role === "assistant") {
          input.onModelTiming?.("end");
          assistants.push(event.message);
        }
      });
      const abort = () => agent.abort();
      input.signal.addEventListener("abort", abort, { once: true });
      try {
        if (input.signal.aborted) return { kind: "aborted", text: "" };
        // prompt() does not reject on a model error nor on an abort: it resolves, and the outcome is in the last
        // message (spike #7).
        if (input.resume === undefined) {
          const conversation = promptOf(input.messages, input.images ?? [], model.input);
          await agent.prompt([...conversation, ...(input.contextSuffix ? [userMessage(input.contextSuffix)] : [])]);
        } else await agent.continue();
      } finally {
        input.signal.removeEventListener("abort", abort);
        unsubscribe();
      }

      const last = assistants.at(-1);
      const withKept = (text: string) => [...kept, text].filter((each) => each.trim() !== "").join("\n\n");
      // After an abort pi may report "error" rather than "aborted"; the signal tells a cancellation (spike #7).
      if (input.signal.aborted) return { kind: "aborted", text: withKept(written) };
      if (!last) throw new AgentRuntimeError("The model produced no reply", { retryable: true });
      // #1121: a reply that ends without text to post (a limit, a failure) drops what the steered calls wrote; the run
      // is told its size. A pause does not drop it: the transcript keeps it.
      const dropKept = () => {
        if (kept.length > 0) input.onUnpostedText?.(kept.reduce((total, text) => total + text.length, 0));
      };
      if (last.stopReason === "error") {
        dropKept();
        // #1225: a stream the gateway opened and that failed later carries the provider's failure in its events.
        const opened = typeof gatewayAnswer === "object" && gatewayAnswer.status < 400;
        if (gateway && !opened) throw gatewayFailureOf(gatewayAnswer);
        throw failureOf(last, responseStatus, quotaExhausted, gateway ? "provider" : undefined);
      }

      const usage = assistants
        .map((message) => usageOf(message, price, billingPath))
        .reduce((total, call) => ({
          inputTokens: total.inputTokens + call.inputTokens,
          outputTokens: total.outputTokens + call.outputTokens,
          ...((total.reasoningTokens ?? call.reasoningTokens) !== undefined && {
            reasoningTokens: (total.reasoningTokens ?? 0) + (call.reasoningTokens ?? 0),
          }),
          cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
          cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
          totalTokens: total.totalTokens + call.totalTokens,
          costUsd: total.costUsd + call.costUsd,
          billingPath,
          priceVersion: MODEL_PRICES_VERSION,
        }));
      if (pausedCallId !== undefined) {
        const messages = agent.state.messages.filter((message) => message.role !== "system");
        // #1403: what the paused step loaded counts as loaded: the reply that goes on is its next call.
        takeLoaded();
        // #1404 (ADR-0167): the transcript keeps every name loaded in the Run, those the current tools no longer have
        // included, so a later resume still counts them in the Run's limit; only the declared set is filtered.
        const everLoaded = [...new Set([...loadedBefore, ...loaded])];
        return {
          kind: "paused",
          usage,
          transcript: {
            messages: withoutFiles(messages),
            pausedCallId,
            ...(contextSuffixIndex !== undefined && { contextSuffixIndex }),
            ...(kept.length > 0 && { kept }),
            ...(everLoaded.length > 0 && { loaded: everLoaded }),
          },
        };
      }
      if (cannotReply !== undefined) return { kind: "finished", text: withKept(cannotReply), usage };
      if (stopped) {
        dropKept();
        return { kind: "stopped", usage };
      }
      return { kind: "finished", text: withKept(textOf(last)), usage };
    },
  };
}
