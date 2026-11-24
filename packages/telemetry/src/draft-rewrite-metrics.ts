import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_ROOM_DRAFT_REWRITE_OUTCOME, METRIC_ROOM_DRAFT_REWRITE_COUNT } from "./names.ts";

// #709 (d): the use of the composer's "Write with AI", counted without content.

let rewrites: Counter | undefined;

/** What became of a rewrite asked: rewritten, or refused and why. */
export type DraftRewriteOutcome =
  | "rewritten"
  | "room_not_found"
  | "not_a_member"
  | "room_archived"
  | "rate_limited"
  | "draft_rewrite_unavailable"
  // #1338: refused, the workspace out of credits with the billing switch on.
  | "out_of_credits";

/** A rewrite asked, counted by its outcome only: no workspace, Room, style nor text (ADR-0014). */
export function recordDraftRewrite(outcome: DraftRewriteOutcome): void {
  rewrites ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_ROOM_DRAFT_REWRITE_COUNT, {
    unit: "{rewrite}",
    description: "Drafts rewritten by the workspace's model, by outcome",
  });
  rewrites.add(1, { [ATTR_AGORA_ROOM_DRAFT_REWRITE_OUTCOME]: outcome });
}
