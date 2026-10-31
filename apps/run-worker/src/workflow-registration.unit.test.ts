import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { workflowsPath } from "./worker.ts";

// fails if: the production worker still registers the retired per-agent queue instead of only the Room schedule.
it("registers only the Room schedule, the run and the Tools' listing in the production worker", () => {
  const registered = [...readFileSync(workflowsPath, "utf8").matchAll(/export \{ (\w+) \}/g)].map((match) => match[1]);
  expect(registered).toEqual(["agentRunWorkflow", "roomScheduleWorkflow", "toolOperationsWorkflow"]);
});
