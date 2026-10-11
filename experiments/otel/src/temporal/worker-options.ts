import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
  OpenTelemetryActivityOutboundInterceptor,
} from "@temporalio/interceptors-opentelemetry-v2";
import type { WorkerOptions } from "@temporalio/worker";
import type { Telemetry } from "../telemetry/sdk.ts";

export const workflowsPath = fileURLToPath(new URL("./workflows.ts", import.meta.url));
// Módulo do próprio pacote que exporta os três interceptadores de workflow (entrada, saída e
// internos). Ele é empacotado junto com os workflows e roda dentro do sandbox.
const workflowInterceptorsPath = createRequire(import.meta.url).resolve(
  "@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors",
);

/**
 * O que o worker precisa para o rastro atravessar workflow e activity. Sem telemetria devolve
 * um objeto vazio, e o worker roda exatamente como antes.
 */
export function tracingWorkerOptions(telemetry: Telemetry | undefined): Pick<WorkerOptions, "interceptors" | "sinks"> {
  if (!telemetry) return {};
  return {
    interceptors: {
      workflowModules: [workflowInterceptorsPath],
      activity: [
        (ctx) => ({
          inbound: new OpenTelemetryActivityInboundInterceptor(ctx),
          outbound: new OpenTelemetryActivityOutboundInterceptor(ctx),
        }),
      ],
    },
    // O workflow roda num sandbox sem rede: os spans dele saem por este canal para o mesmo
    // processador (e portanto a mesma lista de permitidos) do resto do processo.
    sinks: { exporter: makeWorkflowExporter(telemetry.spanProcessor, telemetry.resource) },
  };
}
