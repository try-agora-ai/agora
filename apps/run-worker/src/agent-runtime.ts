import { createPiAgentRuntime } from "@agora/domain";
import { recordSubscriptionRefresh } from "@agora/telemetry";
import type { loadConfig } from "./config.ts";

/** The composition used by main and tested without starting its infrastructure connections. */
export function createAgentRuntime(config: ReturnType<typeof loadConfig>) {
  return createPiAgentRuntime({
    ...config.openai,
    gateway: config.llmGateway,
    subscriptions: config.subscriptions,
    onRefresh: recordSubscriptionRefresh,
    // #1313: the models the worker calls on its own, besides the agents': the runtime refuses to start unpriced.
    models: [
      config.memoryMaintenanceModel,
      ...(config.outputCheckerModel === undefined ? [] : [config.outputCheckerModel]),
      ...(config.calls === undefined ? [] : [config.calls.judgeModel, config.calls.notesModel]),
    ],
  });
}
