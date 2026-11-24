import { type AgoraHelpPages, recordAssistUsage, writeAgentAssist } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** #761, ADR-0083: what the Run Worker does for Metis in the agent's editor: the model is called here only. */
export type AgentAssistActivities = {
  /** Answers the ask left in Valkey, and leaves the answer next to it. */
  assistAgent(ask: Parameters<typeof writeAgentAssist>[1]): Promise<void>;
};

export function createAgentAssistActivities(
  deps: Pick<ActivityDeps, "redis" | "agentRuntime" | "db" | "clock" | "logger" | "billing"> & {
    agoraHelp: AgoraHelpPages;
  },
): AgentAssistActivities {
  return {
    // #1338: each call the answer took is a usage event of the workspace, keyed by the ask.
    assistAgent: async (input) => recordAssistUsage(deps, input, await writeAgentAssist(deps, input)),
  };
}
