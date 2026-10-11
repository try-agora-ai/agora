// Os interceptadores de OpenTelemetry mexem no determinismo do workflow? Roda o mesmo workflow
// com e sem eles, guarda os dois históricos e reexecuta cada um nas duas configurações.
import { Client, Connection } from "@temporalio/client";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry-v2";
import { DefaultLogger, NativeConnection, Runtime, Worker } from "@temporalio/worker";
import { startTelemetry } from "../src/telemetry/sdk.ts";
import * as activities from "../src/temporal/activities.ts";
import { tracingWorkerOptions, workflowsPath } from "../src/temporal/worker-options.ts";
import { ports, say, startDownstream, startTemporal } from "./lib.mjs";

Runtime.install({ logger: new DefaultLogger("WARN") });
process.env.SPIKE_DOWNSTREAM_URL = `http://127.0.0.1:${ports.downstream}`;
// Não há coletor nesta verificação: os spans são só contados, e o envio falha em silêncio.
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
const telemetry = startTelemetry();

// Conta os spans de workflow que chegam ao exportador, para ver se a reexecução os duplica.
let workflowSpans = 0;
const counting = {
  ...telemetry,
  spanProcessor: {
    onStart: () => {},
    onEnd: () => {
      workflowSpans += 1;
    },
    forceFlush: async () => {},
    shutdown: async () => {},
  },
};
const variants = { "com interceptadores": tracingWorkerOptions(counting), "sem interceptadores": {} };

const temporal = await startTemporal();
const downstream = await startDownstream();
try {
  const connection = await Connection.connect({ address: temporal.address });
  const nativeConnection = await NativeConnection.connect({ address: temporal.address });
  const histories = {};

  for (const [label, options] of Object.entries(variants)) {
    const taskQueue = `replay-${label.replaceAll(" ", "-")}`;
    const traced = label.startsWith("com");
    const client = new Client({
      connection,
      interceptors: traced ? { workflow: [new OpenTelemetryWorkflowClientInterceptor()] } : {},
    });
    const worker = await Worker.create({
      connection: nativeConnection,
      taskQueue,
      workflowsPath,
      activities,
      ...options,
    });
    const before = workflowSpans;
    const history = await worker.runUntil(async () => {
      const handle = await client.workflow.start("spikeRun", {
        taskQueue,
        workflowId: taskQueue,
        args: [{ roomId: "room_1", runId: "run_1" }],
      });
      await handle.result();
      return handle.fetchHistory();
    });
    histories[label] = history;
    const events = history.events.map((event) => {
      const attributes = event.workflowExecutionStartedEventAttributes ?? event.activityTaskScheduledEventAttributes;
      const headers = Object.keys(attributes?.header?.fields ?? {});
      return headers.length ? `${eventName(event)}[cabeçalhos: ${headers.join(",")}]` : eventName(event);
    });
    say(
      `\nExecução ${label}: ${history.events.length} eventos; spans de workflow exportados: ${workflowSpans - before}`,
    );
    say(`  ${events.join(" → ")}`);
  }

  say("\nReexecução (replay) de cada histórico em cada configuração:");
  say("histórico gravado      | reexecutado            | resultado");
  for (const recorded of Object.keys(variants)) {
    for (const [replayed, options] of Object.entries(variants)) {
      const before = workflowSpans;
      let outcome;
      try {
        await Worker.runReplayHistory({ workflowsPath, ...options }, structuredClone(histories[recorded]));
        outcome = `ok, sem erro de determinismo; spans exportados na reexecução: ${workflowSpans - before}`;
      } catch (error) {
        outcome = `FALHOU: ${error.name}: ${String(error.message).split("\n")[0]}`;
        process.exitCode = 1;
      }
      say(`${recorded.padEnd(22)} | ${replayed.padEnd(22)} | ${outcome}`);
    }
  }
  await connection.close();
  await nativeConnection.close();
} finally {
  await downstream.stop();
  await temporal.stop();
  await telemetry.shutdown().catch(() => {});
}

function eventName(event) {
  const names = {
    1: "WorkflowExecutionStarted",
    2: "WorkflowExecutionCompleted",
    5: "WorkflowTaskScheduled",
    6: "WorkflowTaskStarted",
    7: "WorkflowTaskCompleted",
    10: "ActivityTaskScheduled",
    11: "ActivityTaskStarted",
    12: "ActivityTaskCompleted",
  };
  return names[event.eventType] ?? String(event.eventType);
}
