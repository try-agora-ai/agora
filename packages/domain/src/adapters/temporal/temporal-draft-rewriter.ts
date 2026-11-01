import { DRAFT_REWRITE_WORKFLOW } from "@agora/contracts";
import type { DraftRewriter } from "../../ports/draft-rewriter.ts";
import { runShortWorkflow, type ShortWorkflowClient, type TemporalOptions, temporalClient } from "./short-workflow.ts";

// #709 (d), ADR-0084: the API asks the Run Worker for a draft's rewrite by a short workflow on its task queue, which
// carries ids only, and waits for it: the model's 20 s, with room for the worker to take the task.
const DEADLINE = "30 seconds";

/** `client` is Temporal's in production; a test gives one that answers as Temporal would, with no server. */
export function createTemporalDraftRewriter(
  options: TemporalOptions,
  client: ShortWorkflowClient = temporalClient(options),
): DraftRewriter {
  return {
    rewrite: (input) => runShortWorkflow(client, DRAFT_REWRITE_WORKFLOW, "draft-rewrite", DEADLINE, input),
    close: () => client.connection.close(),
  };
}
