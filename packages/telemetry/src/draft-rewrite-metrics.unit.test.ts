import { expect, it } from "vitest";
import { recordDraftRewrite } from "./draft-rewrite-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: a rewrite asked is not counted by its outcome, or the count carries anything else (ADR-0014)
it("each rewrite asked is counted by its outcome, and by nothing else", async () => {
  recordDraftRewrite("rewritten");
  recordDraftRewrite("rewritten");
  recordDraftRewrite("rate_limited");

  expect(await counted("agora.room.draft_rewrite.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{rewrite}",
      description: "Drafts rewritten by the workspace's model, by outcome",
      points: [
        { attributes: { "agora.room.draft_rewrite.outcome": "rewritten" }, value: 2 },
        { attributes: { "agora.room.draft_rewrite.outcome": "rate_limited" }, value: 1 },
      ],
    },
  ]);
});
