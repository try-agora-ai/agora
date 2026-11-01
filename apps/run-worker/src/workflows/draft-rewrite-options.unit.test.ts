import { expect, it } from "vitest";
import { DRAFT_REWRITE_ACTIVITY } from "./draft-rewrite-options.ts";

// fails if: the rewrite is tried again while the person waits, or its activity can outlast the API's 30 s wait or end
// before the model's 20 s (ADR-0084)
it("the rewrite's activity is tried once, and ends between the model's 20 s and the API's 30 s", () => {
  const seconds = Number(DRAFT_REWRITE_ACTIVITY.startToCloseTimeout.replace(" seconds", ""));

  expect(DRAFT_REWRITE_ACTIVITY.retry).toEqual({ maximumAttempts: 1 });
  expect(seconds).toBeGreaterThan(20);
  expect(seconds).toBeLessThan(30);
});
