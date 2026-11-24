import { recordAssistUsage, writeDraftRewrite } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** #709 (d), ADR-0084: what the Run Worker does for the API's "Write with AI": the model is called here only. */
export type DraftActivities = {
  /** Rewrites the draft left in Valkey for the ask, and leaves the rewrite next to it. */
  rewriteDraft(ask: Parameters<typeof writeDraftRewrite>[1]): Promise<void>;
};

export function createDraftActivities(
  deps: Pick<ActivityDeps, "redis" | "agentRuntime" | "db" | "clock" | "logger" | "billing">,
): DraftActivities {
  return {
    // #1338: the rewrite's call is a usage event of the workspace, keyed by the ask.
    rewriteDraft: async (input) => recordAssistUsage(deps, input, await writeDraftRewrite(deps, input)),
  };
}
