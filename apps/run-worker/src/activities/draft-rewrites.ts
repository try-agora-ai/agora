import { writeDraftRewrite } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** #709 (d), ADR-0084: what the Run Worker does for the API's "Write with AI": the model is called here only. */
export type DraftActivities = {
  /** Rewrites the draft left in Valkey under `requestId`, and leaves the rewrite next to it. */
  rewriteDraft(input: { workspaceId: string; requestId: string }): Promise<void>;
};

export function createDraftActivities(deps: Pick<ActivityDeps, "redis" | "agentRuntime">): DraftActivities {
  return { rewriteDraft: (input) => writeDraftRewrite(deps, input) };
}
