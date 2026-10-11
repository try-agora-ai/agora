// Workflow: só orquestra. Importa do pi apenas TIPOS (apagados na compilação), para provar que o
// empacotador de workflows do Temporal não tenta carregar o pacote.
import type { Usage } from "@earendil-works/pi-ai";
import { ActivityCancellationType, proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities/index.ts";
import type { AgentTurnResult, AgentTurnWorkflowInput } from "../shared.ts";

/** Só existe para o tipo do pi ser usado de verdade no arquivo do workflow. */
export type PiCostBreakdown = Usage["cost"];

export async function agentTurnWorkflow(input: AgentTurnWorkflowInput): Promise<AgentTurnResult> {
  const { runAgentTurn } = proxyActivities<typeof activities>({
    startToCloseTimeout: input.activity.startToCloseTimeoutMs,
    ...(input.activity.heartbeatTimeoutMs > 0 ? { heartbeatTimeout: input.activity.heartbeatTimeoutMs } : {}),
    // O workflow espera a activity confirmar o cancelamento antes de seguir: é o que permite
    // registrar o que o agent já tinha produzido.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { maximumAttempts: input.activity.maximumAttempts, initialInterval: 500, backoffCoefficient: 1 },
  });
  return await runAgentTurn(input.turn);
}

/** Usado pelo cenário de serialização: devolve o que a activity de sondagem devolveu. */
export async function probeWorkflow(): Promise<Record<string, unknown>> {
  const { serializationProbe } = proxyActivities<typeof activities>({ startToCloseTimeout: 10_000 });
  return await serializationProbe();
}
