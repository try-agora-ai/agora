// Cenários do experimento. Cada um imprime a evidência de um ponto da issue #7.
//   node src/scenarios.ts demo            → texto e uso devolvidos por uma activity
//   node src/scenarios.ts all             → todos
// Sem TEMPORAL_ADDRESS, sobe o servidor de desenvolvimento pelo `@temporalio/testing`
// (`TestWorkflowEnvironment.createLocal()`); com TEMPORAL_ADDRESS, usa um servidor já no ar
// (`temporal server start-dev`).
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type Client,
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
  type WorkflowHandle,
  type WorkflowHandleWithFirstExecutionRunId,
} from "@temporalio/client";
// O @temporalio/proto é CommonJS sem exports nomeados detectáveis: em ESM só o default funciona.
import proto from "@temporalio/proto";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { DefaultLogger, Runtime, type WorkerOptions } from "@temporalio/worker";
import { digestOf, lastResults } from "./activities/run-agent-turn.ts";
import {
  type ActivityTuning,
  type AgentTurnInput,
  type AgentTurnResult,
  type AgentTurnWorkflowInput,
  type ProviderKind,
  TASK_QUEUE,
} from "./shared.ts";
import { onTrace, resetTraceClock, trace } from "./trace.ts";
import { createWorker } from "./worker-factory.ts";

const hasKey = Boolean(process.env.OPENAI_API_KEY);
/** Provedor dos cenários que valem a pena conferir contra o modelo real. */
const realProvider: ProviderKind = process.env.PI_PROVIDER === "faux" || !hasKey ? "faux" : "openai";
const modelId = process.env.PI_MODEL ?? "gpt-4.1-nano";

const out = (line = "") => process.stdout.write(`${line}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const longText = (words: number) => Array.from({ length: words }, (_, index) => `palavra${index}`).join(" ");

const baseTurn: AgentTurnInput = {
  prompt: "Reply with exactly: pong",
  provider: "faux",
  modelId,
  heartbeatEveryMs: 1000,
  onCancel: "throw",
};
const baseTuning: ActivityTuning = { startToCloseTimeoutMs: 120_000, heartbeatTimeoutMs: 10_000, maximumAttempts: 2 };

interface Env {
  client: Client;
  env: TestWorkflowEnvironment;
}

function start(
  env: Env,
  input: AgentTurnWorkflowInput,
  workflowId = `exp-${randomUUID()}`,
): Promise<WorkflowHandleWithFirstExecutionRunId> {
  return env.client.workflow.start("agentTurnWorkflow", { taskQueue: TASK_QUEUE, workflowId, args: [input] });
}

async function withWorker<T>(env: Env, overrides: Partial<WorkerOptions>, body: () => Promise<T>): Promise<T> {
  const worker = await createWorker(env.env.nativeConnection, { maxHeartbeatThrottleInterval: 1000, ...overrides });
  return await worker.runUntil(body);
}

/** Resumo do desfecho de um workflow, sem depender de classes de erro na saída. */
async function outcome(handle: WorkflowHandle): Promise<{ status: string; result?: AgentTurnResult; cause?: string }> {
  try {
    const result = (await handle.result()) as AgentTurnResult;
    return { status: "COMPLETED", result };
  } catch (error) {
    if (!(error instanceof WorkflowFailedError)) throw error;
    const chain: string[] = [];
    for (let cause: unknown = error.cause; cause instanceof Error; cause = cause.cause) {
      chain.push(`${cause.name}: ${cause.message}`);
    }
    const description = await handle.describe();
    return { status: description.status.name, cause: chain.join(" <- ") };
  }
}

const { EventType, TimeoutType } = proto.temporal.api.enums.v1;

async function historyTypes(handle: WorkflowHandle): Promise<string[]> {
  const history = await handle.fetchHistory();
  return (history.events ?? []).map((event) => {
    const type = (EventType[event.eventType ?? 0] ?? "?").replace("EVENT_TYPE_", "");
    const timeout = event.activityTaskTimedOutEventAttributes?.failure?.timeoutFailureInfo?.timeoutType;
    const attempt = event.activityTaskStartedEventAttributes?.attempt;
    return timeout != null
      ? `${type}(${TimeoutType[timeout]})`
      : attempt != null
        ? `${type}(attempt=${attempt})`
        : type;
  });
}

// ---------------------------------------------------------------------------------------------

/** Critério 1: um comando mostra texto e uso devolvidos por uma activity. */
async function demo(env: Env) {
  const turn: AgentTurnInput =
    realProvider === "openai"
      ? { ...baseTurn, provider: "openai", prompt: "In one short sentence, what is a Temporal activity?" }
      : { ...baseTurn, faux: { text: "Resposta do provedor de teste (faux).", tokensPerSecond: 0 } };
  const result = await withWorker(env, {}, async () => (await start(env, { turn, activity: baseTuning })).result());
  out("\nResultado devolvido pela activity, lido pelo cliente depois de atravessar o workflow:");
  out(JSON.stringify(result, null, 2));
}

/** Ponto 3: o cancelamento chega ao sinal de abort do pi e interrompe a chamada ao modelo. */
async function cancel(env: Env) {
  const turn: AgentTurnInput =
    realProvider === "openai"
      ? {
          ...baseTurn,
          provider: "openai",
          prompt: "Write a detailed 1500-word essay about the history of the printing press.",
        }
      : { ...baseTurn, faux: { text: longText(2000), tokensPerSecond: 30 } };
  for (const onCancel of ["throw", "return"] as const) {
    resetTraceClock();
    out(
      `\n--- activity que, depois do abort, ${onCancel === "throw" ? "lança CancelledFailure" : "devolve o parcial"} ---`,
    );
    await withWorker(env, {}, async () => {
      const handle = await start(env, {
        turn: { ...turn, onCancel },
        activity: { ...baseTuning, heartbeatTimeoutMs: 5000 },
      });
      const firstDelta = new Promise<void>((resolve) => {
        const off = onTrace((_source, message) => {
          if (message === "primeiro text_delta") {
            off();
            resolve();
          }
        });
      });
      await firstDelta;
      await sleep(1500);
      const cancelAt = Date.now();
      trace("cliente", "handle.cancel()");
      await handle.cancel();
      const final = await outcome(handle);
      trace("cliente", "workflow fechado", {
        status: final.status,
        msDesdeOCancel: Date.now() - cancelAt,
        causa: final.cause ?? null,
        resultado: final.result
          ? { stopReason: final.result.stopReason, chars: final.result.text.length, usage: final.result.usage }
          : null,
      });
    });
  }
}

/** Ponto 3, cuidado: o cancelamento só chega à activity na resposta de um heartbeat. */
async function cancelLatency(env: Env) {
  const turn: AgentTurnInput = { ...baseTurn, faux: { text: longText(4000), tokensPerSecond: 30 } };
  const cases: { label: string; tuning: ActivityTuning; worker: Partial<WorkerOptions>; heartbeatEveryMs: number }[] = [
    {
      label: "heartbeatTimeout 30s, worker padrão (heartbeats agrupados a cada 0,8 × 30s = 24s)",
      tuning: { ...baseTuning, heartbeatTimeoutMs: 30_000 },
      worker: { maxHeartbeatThrottleInterval: 60_000 },
      heartbeatEveryMs: 1000,
    },
    {
      label: "heartbeatTimeout 30s, worker com maxHeartbeatThrottleInterval 1s",
      tuning: { ...baseTuning, heartbeatTimeoutMs: 30_000 },
      worker: { maxHeartbeatThrottleInterval: 1000 },
      heartbeatEveryMs: 1000,
    },
    {
      label: "sem heartbeat nenhum (limite: startToCloseTimeout de 20s)",
      tuning: { startToCloseTimeoutMs: 20_000, heartbeatTimeoutMs: 0, maximumAttempts: 1 },
      worker: {},
      heartbeatEveryMs: 0,
    },
  ];
  for (const testCase of cases) {
    resetTraceClock();
    out(`\n--- ${testCase.label} ---`);
    await withWorker(env, testCase.worker, async () => {
      const handle = await start(env, {
        turn: { ...turn, heartbeatEveryMs: testCase.heartbeatEveryMs },
        activity: testCase.tuning,
      });
      await sleep(3000);
      const cancelAt = Date.now();
      trace("cliente", "handle.cancel()");
      await handle.cancel();
      const final = await outcome(handle);
      trace("cliente", "workflow fechado", {
        status: final.status,
        msDesdeOCancel: Date.now() - cancelAt,
        causa: final.cause ?? null,
      });
    });
  }
}

/** Ponto 4: heartbeat e tempo limite em geração longa. */
async function heartbeat(env: Env) {
  // ~15s de geração com heartbeatTimeout de 4s.
  const turn: AgentTurnInput = { ...baseTurn, faux: { text: longText(150), tokensPerSecond: 30 } };
  const tuning: ActivityTuning = { startToCloseTimeoutMs: 60_000, heartbeatTimeoutMs: 4000, maximumAttempts: 1 };
  for (const heartbeatEveryMs of [0, 1000]) {
    resetTraceClock();
    out(
      `\n--- geração de ~15s, heartbeatTimeout 4s, ${heartbeatEveryMs === 0 ? "SEM heartbeat" : "heartbeat a cada 1s"} ---`,
    );
    await withWorker(env, {}, async () => {
      const handle = await start(env, { turn: { ...turn, heartbeatEveryMs }, activity: tuning });
      const final = await outcome(handle);
      trace("cliente", "workflow fechado", {
        status: final.status,
        causa: final.cause ?? null,
        resultado: final.result ? { chars: final.result.text.length, durationMs: final.result.durationMs } : null,
      });
      out(`histórico: ${(await historyTypes(handle)).filter((type) => type.startsWith("ACTIVITY")).join(" → ")}`);
      // A activity que perdeu o heartbeat continua rodando no worker até perceber o cancelamento.
      await sleep(heartbeatEveryMs === 0 ? 2000 : 0);
    });
  }
}

/** Ponto 6: o que o pi informa sobre uma tool em andamento quando o cancelamento chega. */
async function tool(env: Env) {
  for (const honorsAbort of [true, false]) {
    resetTraceClock();
    out(`\n--- tool de 8s que ${honorsAbort ? "respeita" : "IGNORA"} o signal; cancelamento aos ~3s ---`);
    const turn: AgentTurnInput = {
      ...baseTurn,
      prompt: "Call slow_tool with seconds=8 and then say done.",
      faux: { text: "done", tokensPerSecond: 0, toolSeconds: 8 },
      slowTool: { honorsAbort },
      onCancel: "return",
    };
    await withWorker(env, {}, async () => {
      const handle = await start(env, { turn, activity: { ...baseTuning, heartbeatTimeoutMs: 5000 } });
      await sleep(3300);
      const cancelAt = Date.now();
      trace("cliente", "handle.cancel()");
      await handle.cancel();
      const final = await outcome(handle);
      trace("cliente", "workflow fechado", {
        status: final.status,
        msDesdeOCancel: Date.now() - cancelAt,
        toolCalls: final.result?.toolCalls ?? null,
        modelCalls: final.result?.modelCalls ?? null,
        stopReason: final.result?.stopReason ?? null,
      });
    });
  }
  if (realProvider === "openai") {
    resetTraceClock();
    out("\n--- mesma coisa com o modelo real pedindo a tool (gpt), tool respeita o signal ---");
    const turn: AgentTurnInput = {
      ...baseTurn,
      provider: "openai",
      prompt: "Call the slow_tool tool with seconds=8. After it returns, reply with the single word done.",
      slowTool: { honorsAbort: true },
      onCancel: "return",
    };
    await withWorker(env, {}, async () => {
      const handle = await start(env, { turn, activity: { ...baseTuning, heartbeatTimeoutMs: 5000 } });
      const toolStarted = new Promise<void>((resolve) => {
        const off = onTrace((_source, message) => {
          if (message === "evento tool_execution_start") {
            off();
            resolve();
          }
        });
      });
      await toolStarted;
      await sleep(2300);
      trace("cliente", "handle.cancel()");
      await handle.cancel();
      const final = await outcome(handle);
      trace("cliente", "workflow fechado", {
        status: final.status,
        toolCalls: final.result?.toolCalls ?? null,
        usage: final.result?.usage ?? null,
      });
    });
  }
}

/** Ponto 5: o worker morre no meio da geração e a activity é repetida em outro worker. */
async function crash(env: Env) {
  const workerEntry = fileURLToPath(new URL("./worker.ts", import.meta.url));
  const spawnWorker = (label: string, extraEnv: Record<string, string> = {}): ChildProcess => {
    const child = spawn(process.execPath, [workerEntry], {
      env: { ...process.env, TEMPORAL_ADDRESS: env.env.address, WORKER_LABEL: label, ...extraEnv },
      stdio: ["ignore", "inherit", "inherit"],
    });
    return child;
  };
  const exited = (child: ChildProcess) =>
    new Promise<string>((resolve) => child.once("exit", (code, signal) => resolve(signal ?? `code ${code}`)));
  const ready = (label: string) =>
    // O filho escreve no mesmo stdout; damos tempo para empacotar o workflow e começar a escutar.
    sleep(4000).then(() => trace("cenário", `${label} deve estar escutando`));

  // ~20s de geração; a queda acontece aos ~4s.
  const useReal = realProvider === "openai" && process.env.CRASH_REAL === "1";
  const turn: AgentTurnInput = useReal
    ? {
        ...baseTurn,
        provider: "openai",
        prompt: "Write a detailed 1500-word essay about the history of the printing press.",
      }
    : { ...baseTurn, faux: { text: longText(200), tokensPerSecond: 30 } };
  const tuning: ActivityTuning = { startToCloseTimeoutMs: 120_000, heartbeatTimeoutMs: 5000, maximumAttempts: 3 };

  resetTraceClock();
  out("\n--- queda brusca: SIGKILL no worker durante a geração (heartbeatTimeout 5s) ---");
  {
    const first = spawnWorker("worker-A");
    await ready("worker-A");
    const handle = await start(env, { turn, activity: tuning });
    // O modelo real escreve rápido: a queda precisa vir logo depois do primeiro token.
    await sleep(useReal ? 1500 : 4000);
    const firstExit = exited(first);
    first.kill("SIGKILL");
    trace("cenário", "worker-A recebeu SIGKILL", { saída: await firstExit });
    const second = spawnWorker("worker-B");
    const final = await outcome(handle);
    trace("cliente", "workflow fechado", {
      status: final.status,
      attempt: final.result?.attempt ?? null,
      chars: final.result?.text.length ?? null,
      usage: final.result?.usage ?? null,
    });
    out(`histórico: ${(await historyTypes(handle)).filter((type) => type.startsWith("ACTIVITY")).join(" → ")}`);
    const secondExit = exited(second);
    second.kill("SIGTERM");
    trace("cenário", "worker-B encerrado", { saída: await secondExit });
  }

  for (const graceMs of [0, 8000]) {
    resetTraceClock();
    out(`\n--- encerramento ordenado: SIGTERM no worker durante a geração, shutdownGraceTime ${graceMs}ms ---`);
    const first = spawnWorker("worker-C", { SHUTDOWN_GRACE_MS: String(graceMs) });
    await ready("worker-C");
    const handle = await start(env, {
      turn: { ...baseTurn, faux: { text: longText(60), tokensPerSecond: 30 } },
      activity: tuning,
    });
    await sleep(2000);
    const firstExit = exited(first);
    first.kill("SIGTERM");
    trace("cenário", "worker-C recebeu SIGTERM");
    trace("cenário", "worker-C saiu", { saída: await firstExit });
    const second = spawnWorker("worker-D");
    const final = await outcome(handle);
    trace("cliente", "workflow fechado", {
      status: final.status,
      attempt: final.result?.attempt ?? null,
      causa: final.cause ?? null,
    });
    out(`histórico: ${(await historyTypes(handle)).filter((type) => type.startsWith("ACTIVITY")).join(" → ")}`);
    const secondExit = exited(second);
    second.kill("SIGTERM");
    await secondExit;
  }
}

/** Ponto 7: o resultado atravessa a serialização do Temporal intacto? */
async function serialization(env: Env) {
  await withWorker(env, {}, async () => {
    lastResults.length = 0;
    const turn: AgentTurnInput = {
      ...baseTurn,
      provider: realProvider,
      prompt: "Reply with exactly this text and nothing else: Olá, Ágora — ação, coração, 日本語, 🙂.",
      faux: { text: "Olá, Ágora — ação, coração, 日本語, 🙂.", tokensPerSecond: 0 },
    };
    const received = (await (await start(env, { turn, activity: baseTuning })).result()) as AgentTurnResult;
    const original = lastResults.at(-1);
    assert.ok(original, "a activity deveria ter guardado o resultado original");
    // deepStrictEqual compara também protótipos: passa só se o que chegou é igual e é objeto simples.
    assert.deepStrictEqual(received, original);
    assert.notEqual(received, original);
    out(
      `\nresultado da activity (objeto simples): digest na activity ${digestOf(original)}, no cliente ${digestOf(received)}`,
    );
    out(
      `deepStrictEqual(recebido, original): passou; custo ${received.usage.costUsd} (${typeof received.usage.costUsd}); texto "${received.text}"`,
    );

    const probe = await env.client.workflow.execute("probeWorkflow", {
      taskQueue: TASK_QUEUE,
      workflowId: `exp-${randomUUID()}`,
    });
    out("\no que chega quando a activity devolve valores que NÃO são objeto simples:");
    out(JSON.stringify(probe, null, 2));
  });
}

/** Ponto 8: a política de reuso de id do workflow precisa rejeitar duplicata? */
async function idReuse(env: Env) {
  const turn: AgentTurnInput = { ...baseTurn, faux: { text: "pong", tokensPerSecond: 0 } };
  const input: AgentTurnWorkflowInput = { turn, activity: baseTuning };
  let activityRuns = 0;
  const off = onTrace((source, message) => {
    if (source === "activity" && message.startsWith("início")) activityRuns++;
  });
  const attempt = async (label: string, run: () => Promise<WorkflowHandleWithFirstExecutionRunId>) => {
    try {
      const handle = await run();
      await handle.result();
      out(
        `${label}: iniciou (runId ${handle.firstExecutionRunId.slice(0, 8)}…) e concluiu; execuções da activity até aqui: ${activityRuns}`,
      );
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      out(`${label}: REJEITADO com ${error.name}; execuções da activity até aqui: ${activityRuns}`);
    }
  };
  await withWorker(env, {}, async () => {
    resetTraceClock();
    const idA = `run-${randomUUID()}`;
    out("\n--- política padrão (ALLOW_DUPLICATE) ---");
    await attempt("1º início", () => start(env, input, idA));
    await attempt("2º início, mesmo id, depois de concluído", () => start(env, input, idA));

    const idB = `run-${randomUUID()}`;
    const startRejecting = () =>
      env.client.workflow.start("agentTurnWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId: idB,
        args: [input],
        workflowIdReusePolicy: "REJECT_DUPLICATE",
      });
    out("\n--- workflowIdReusePolicy: REJECT_DUPLICATE ---");
    await attempt("1º início", startRejecting);
    await attempt("2º início, mesmo id, depois de concluído", startRejecting);

    const idC = `run-${randomUUID()}`;
    const slow: AgentTurnWorkflowInput = {
      turn: { ...turn, faux: { text: longText(30), tokensPerSecond: 30 } },
      activity: baseTuning,
    };
    out("\n--- mesmo id com a execução ainda ABERTA, política padrão ---");
    const running = await start(env, slow, idC);
    await attempt("2º início com o 1º em andamento", () => start(env, slow, idC));
    await running.result();
  });
  off();
}

// ---------------------------------------------------------------------------------------------

const scenarios: Record<string, (env: Env) => Promise<void>> = {
  demo,
  cancel,
  "cancel-latency": cancelLatency,
  heartbeat,
  tool,
  crash,
  serialization,
  "id-reuse": idReuse,
};

const requested = process.argv[2] ?? "demo";
const names = requested === "all" ? Object.keys(scenarios) : [requested];
for (const name of names) {
  if (!scenarios[name]) {
    out(`cenário desconhecido: ${name}. Opções: ${Object.keys(scenarios).join(", ")}, all`);
    process.exit(2);
  }
}

// Lido do disco: o pi-ai não exporta `./package.json`.
const version = (name: string) =>
  (
    JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;
out(
  `node ${process.version} · @temporalio/worker ${version("@temporalio/worker")} · pi-agent-core ${version("@earendil-works/pi-agent-core")} · pi-ai ${version("@earendil-works/pi-ai")}`,
);
out(
  `provedor dos cenários com modelo real: ${realProvider}${realProvider === "openai" ? ` (${modelId})` : " (sem OPENAI_API_KEY ou PI_PROVIDER=faux)"}`,
);

Runtime.install({ logger: new DefaultLogger("WARN") });
const address = process.env.TEMPORAL_ADDRESS;
const testEnv = address
  ? await TestWorkflowEnvironment.createFromExistingServer({ address })
  : await TestWorkflowEnvironment.createLocal();
out(
  `temporal: ${address ? `servidor existente em ${address}` : `servidor de desenvolvimento do @temporalio/testing em ${testEnv.address}`}`,
);
let failed = false;
try {
  for (const name of names) {
    out(`\n================ ${name} ================`);
    resetTraceClock();
    await scenarios[name]?.({ client: testEnv.client, env: testEnv });
  }
} catch (error) {
  failed = true;
  out(`\nFALHOU: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await testEnv.teardown();
}
process.exit(failed ? 1 : 0);
