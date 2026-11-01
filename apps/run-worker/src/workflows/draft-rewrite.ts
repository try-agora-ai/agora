import { proxyActivities } from "@temporalio/workflow";
import type { DraftActivities } from "../activities/draft-rewrites.ts";
import { DRAFT_REWRITE_ACTIVITY } from "./draft-rewrite-options.ts";

// #709 (d), ADR-0084: the API's question for a draft's rewrite, answered by the activity that calls the model. The
// workflow is the activity itself: it has nothing of its own to decide, and its type is the name exported here.
const { rewriteDraft } = proxyActivities<DraftActivities>(DRAFT_REWRITE_ACTIVITY);

export const draftRewriteWorkflow = rewriteDraft;
