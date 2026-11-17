import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { workflowsPath } from "./worker.ts";

// fails if: the production worker omits a supported workflow or registers a retired workflow
it("registers only Metis assistance, agent runs, calls, draft rewrites, Room checkpoints, Room schedules, Routine firings and Tool listings in the production worker", () => {
  const registered = [...readFileSync(workflowsPath, "utf8").matchAll(/export \{ (\w+) \}/g)].map((match) => match[1]);
  expect(registered).toEqual([
    "agentAssistWorkflow",
    "agentRunWorkflow",
    "callSessionWorkflow",
    "draftRewriteWorkflow",
    "roomCheckpoint",
    "roomScheduleWorkflow",
    "routineFireWorkflow",
    "toolOperationsWorkflow",
  ]);
});
