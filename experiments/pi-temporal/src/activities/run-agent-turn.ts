// A activity é o único lugar que importa o pi: ele é ESM puro e roda no processo Node do worker,
// fora do pacote (bundle) dos workflows.
import { createHash } from "node:crypto";
import { Agent, type AgentEvent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  type AssistantMessage,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Model,
  Type,
} from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import type { AgentTurnInput, AgentTurnResult, FauxScript, SlowToolOptions, ToolCallReport } from "../shared.ts";
import { trace } from "../trace.ts";

/** Só para o cenário de serialização, que roda o worker no mesmo processo do cliente. */
export const lastResults: AgentTurnResult[] = [];

export function digestOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function resolveModel(input: AgentTurnInput) {
  const models = createModels();
  // biome-ignore lint/suspicious/noExplicitAny: o pi tipa `AgentState.model` como Model<any>.
  let model: Model<any> | undefined;
  if (input.provider === "faux") {
    const script: FauxScript = input.faux ?? { text: "pong", tokensPerSecond: 0 };
    // O faux estima tokens pelo tamanho do texto e sempre informa custo zero.
    const faux = fauxProvider({ tokensPerSecond: script.tokensPerSecond });
    faux.setResponses(
      script.toolSeconds === undefined
        ? [fauxAssistantMessage(script.text)]
        : [
            fauxAssistantMessage(
              [fauxText("Vou chamar a tool."), fauxToolCall("slow_tool", { seconds: script.toolSeconds })],
              { stopReason: "toolUse" },
            ),
            fauxAssistantMessage(script.text),
          ],
    );
    models.setProvider(faux.provider);
    model = faux.getModel();
  } else {
    // A chave vem de OPENAI_API_KEY no ambiente do worker; o experimento nunca a lê nem a imprime.
    models.setProvider(openaiProvider());
    model = models.getModel("openai", input.modelId);
  }
  if (!model) {
    throw ApplicationFailure.nonRetryable(`modelo desconhecido: ${input.provider}/${input.modelId}`, "UnknownModel");
  }
  return { model, streamFn: models.streamSimple.bind(models) };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tool de teste que demora, para observar o que o pi informa quando o cancelamento chega no meio dela. */
function slowTool(options: SlowToolOptions): AgentTool {
  const parameters = Type.Object({ seconds: Type.Number({ description: "How long to work, in seconds" }) });
  return {
    name: "slow_tool",
    label: "Slow tool",
    description: "Does slow work for the given number of seconds and then reports it finished.",
    parameters,
    execute: async (toolCallId, params, signal, onUpdate) => {
      const seconds = (params as { seconds: number }).seconds;
      for (let elapsed = 1; elapsed <= seconds; elapsed++) {
        await sleep(1000);
        onUpdate?.({ content: [{ type: "text", text: `working: ${elapsed}s` }], details: { elapsed } });
        if (options.honorsAbort && signal?.aborted) {
          trace("tool", "viu signal.aborted e parou", { toolCallId, elapsed });
          throw new Error(`slow_tool interrompida pelo abort depois de ${elapsed}s`);
        }
      }
      trace("tool", "terminou sozinha", { toolCallId, seconds });
      return { content: [{ type: "text", text: `finished after ${seconds}s` }], details: { elapsed: seconds } };
    },
  };
}

const textOf = (message: AssistantMessage) =>
  message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const ctx = Context.current();
  const attempt = ctx.info.attempt;
  const startedAt = Date.now();
  // `heartbeatDetails` traz o último checkpoint da tentativa anterior, se houve.
  trace("activity", `início, tentativa ${attempt}`, {
    heartbeatDetailsDaTentativaAnterior: ctx.info.heartbeatDetails ?? null,
  });

  const { model, streamFn } = resolveModel(input);
  const agent = new Agent({
    initialState: {
      systemPrompt: "You are a terse test assistant.",
      model,
      tools: input.slowTool ? [slowTool(input.slowTool)] : [],
    },
    streamFn,
  });

  let streamedChars = 0;
  let toolUpdates = 0;
  const unsubscribe = agent.subscribe((event: AgentEvent) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      if (streamedChars === 0) trace("pi", "primeiro text_delta");
      streamedChars += event.assistantMessageEvent.delta.length;
    } else if (event.type === "tool_execution_start") {
      trace("pi", "evento tool_execution_start", {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      });
    } else if (event.type === "tool_execution_update") {
      toolUpdates++;
    } else if (event.type === "tool_execution_end") {
      trace("pi", "evento tool_execution_end", {
        toolCallId: event.toolCallId,
        isError: event.isError,
        result: event.result,
        durationMs: event.durationMs ?? null,
      });
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      trace("pi", "evento message_end (assistant)", {
        stopReason: event.message.stopReason,
        errorMessage: event.message.errorMessage ?? null,
        chars: textOf(event.message).length,
      });
    }
  });

  // Cancelamento: o Temporal aborta `cancellationSignal`; nós repassamos ao `agent.abort()`, que aborta o
  // AbortSignal que o pi entrega ao provedor (fetch) e às tools.
  const onCancel = () => {
    trace("activity", "cancellationSignal abortado; chamando agent.abort()", {
      motivo: ctx.cancellationDetails ?? String(ctx.cancellationSignal.reason),
      piNoMomento: {
        isStreaming: agent.state.isStreaming,
        pendingToolCalls: [...agent.state.pendingToolCalls],
        charsRecebidos: streamedChars,
        toolUpdates,
      },
    });
    agent.abort();
  };
  ctx.cancellationSignal.addEventListener("abort", onCancel, { once: true });

  // Heartbeat por relógio, não por token: o modelo pode ficar calado (raciocínio, tool lenta) e a activity
  // precisa continuar provando que está viva. O detalhe é o checkpoint que a próxima tentativa recebe.
  const beat =
    input.heartbeatEveryMs > 0
      ? setInterval(() => ctx.heartbeat({ attempt, streamedChars, toolUpdates }), input.heartbeatEveryMs)
      : undefined;

  try {
    if (ctx.cancellationSignal.aborted) throw new CancelledFailure("cancelada antes de começar");
    // `prompt()` não rejeita em erro de modelo nem em abort: resolve, e o desfecho fica no transcript.
    await agent.prompt(input.prompt);
  } finally {
    clearInterval(beat);
    ctx.cancellationSignal.removeEventListener("abort", onCancel);
    unsubscribe();
  }

  const assistants = agent.state.messages.filter(
    (message): message is AssistantMessage => message.role === "assistant",
  );
  const last = assistants.at(-1);
  if (!last) throw ApplicationFailure.nonRetryable("o pi não produziu mensagem de assistant", "NoAssistantMessage");

  const toolCalls: ToolCallReport[] = agent.state.messages.flatMap((message) =>
    message.role === "toolResult"
      ? [
          {
            toolCallId: message.toolCallId,
            toolName: message.toolName,
            isError: message.isError,
            resultText: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
          },
        ]
      : [],
  );

  const result: AgentTurnResult = {
    text: textOf(last),
    stopReason: last.stopReason,
    errorMessage: last.errorMessage ?? null,
    provider: last.provider,
    model: last.model,
    usage: {
      inputTokens: assistants.reduce((sum, message) => sum + message.usage.input, 0),
      outputTokens: assistants.reduce((sum, message) => sum + message.usage.output, 0),
      cacheReadTokens: assistants.reduce((sum, message) => sum + message.usage.cacheRead, 0),
      cacheWriteTokens: assistants.reduce((sum, message) => sum + message.usage.cacheWrite, 0),
      totalTokens: assistants.reduce((sum, message) => sum + message.usage.totalTokens, 0),
      costUsd: assistants.reduce((sum, message) => sum + message.usage.cost.total, 0),
    },
    modelCalls: assistants.length,
    toolCalls,
    attempt,
    durationMs: Date.now() - startedAt,
  };

  if (ctx.cancellationSignal.aborted) {
    trace("activity", "agent.prompt() resolveu depois do abort; transcript do pi", {
      papeis: agent.state.messages.map((message) => message.role),
      stopReason: result.stopReason,
      errorMessage: result.errorMessage,
      charsParciais: result.text.length,
      toolCalls: result.toolCalls,
      usage: result.usage,
      pendingToolCallsDepois: [...agent.state.pendingToolCalls],
    });
    // Só devolve o parcial quando alguém PEDIU o cancelamento. Em encerramento do worker a tentativa
    // precisa falhar como cancelada, para o Temporal repetir a activity em outro worker.
    if (input.onCancel === "return" && ctx.cancellationDetails?.cancelRequested) return result;
    throw new CancelledFailure("geração interrompida pelo cancelamento da activity");
  }
  if (last.stopReason === "error" || last.stopReason === "aborted") {
    // Erro de modelo vira falha da activity; a política de retry do workflow decide se repete.
    throw ApplicationFailure.create({ message: `pi: ${last.errorMessage ?? last.stopReason}`, type: "PiModelError" });
  }

  trace("activity", "fim", { attempt, digest: digestOf(result), durationMs: result.durationMs });
  lastResults.push(result);
  return result;
}
