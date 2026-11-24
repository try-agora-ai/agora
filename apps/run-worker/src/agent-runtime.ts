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
    // #1313: the model the worker runs through this runtime on its own, besides the agents': the Room's memory. The
    // Output Checker and a call's judge and notes have adapters of their own, not priced yet.
    models: [config.memoryMaintenanceModel],
  });
}
