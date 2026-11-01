import { expect, it } from "vitest";
import { AGENT_ASSIST_ACTIVITY } from "./agent-assist-options.ts";

// fails if: Metis's answer is tried again while the person waits, or its activity can outlast the API's 55 s wait or
// end before the model's 45 s (#761)
it("Metis's activity is tried once, and ends between the model's 45 s and the API's 55 s", () => {
  const seconds = Number(AGENT_ASSIST_ACTIVITY.startToCloseTimeout.replace(" seconds", ""));

  expect(AGENT_ASSIST_ACTIVITY.retry).toEqual({ maximumAttempts: 1 });
  expect(seconds).toBeGreaterThan(45);
  expect(seconds).toBeLessThan(55);
});
