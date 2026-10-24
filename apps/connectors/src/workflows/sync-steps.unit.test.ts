import { expect, it } from "vitest";
import type { SyncWorkflowStart } from "../ports/sync-launcher.ts";
import { nextDelay, type SyncDelay } from "./sync-steps.ts";

const ids = { workspaceId: "w", connectorId: "c", syncId: "s" };

/** The sleeps of a delayed sync whose step fails `tries` times in a row. */
function sleeps(input: SyncWorkflowStart, tries: number): number[] {
  let delay: SyncDelay | null = null;
  const waits: number[] = [];
  for (let i = 0; i < tries; i++) {
    delay = nextDelay(delay, input);
    waits.push(delay.waitMs);
  }
  return waits;
}

// fails if: a delayed sync sleeps the same between every try instead of twice the sleep before, or sleeps past an hour (#317)
it.each([
  {
    retry: { maxAttempts: 12, initialMs: 5_000, maxMs: 600_000 },
    expected: [600_000, 1_200_000, 2_400_000, 3_600_000, 3_600_000, 3_600_000],
  },
  {
    retry: { maxAttempts: 2, initialMs: 50, maxMs: 50 },
    expected: [50, 100, 200, 400, 800, 1_600],
  },
  {
    retry: { maxAttempts: 3, initialMs: 1_000, maxMs: 2_400_000 },
    expected: [2_400_000, 3_600_000, 3_600_000, 3_600_000, 3_600_000, 3_600_000],
  },
])("a delayed sync whose batches wait up to $retry.maxMs ms sleeps $expected", ({ retry, expected }) => {
  expect(sleeps({ ...ids, retry }, 6)).toEqual(expected);
});

// fails if: a sync started before the launcher carried its retry policy sleeps other than its old policy's longest wait
// at first, then twice the sleep before, up to an hour (#317)
it("a sync started without a retry policy sleeps 10 minutes at first, then twice the sleep before, up to an hour", () => {
  expect(sleeps(ids, 5)).toEqual([600_000, 1_200_000, 2_400_000, 3_600_000, 3_600_000]);
});
