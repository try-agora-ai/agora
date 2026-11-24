import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { callWorkflowsPath, workflowsFor, workflowsPath } from "./worker.ts";

const exported = (path: string) =>
  [...readFileSync(path, "utf8").matchAll(/export \{ (\w+) \}/g)].map((match) => match[1]);

// fails if: the production worker omits a supported workflow or registers a retired workflow
it("registers only Metis assistance, agent runs, chat turns, draft rewrites, Room checkpoints, Room schedules, Routine firings and Tool listings in the production worker", () => {
  expect(exported(workflowsPath)).toEqual([
    "agentAssistWorkflow",
    "agentRunWorkflow",
    "chatTurnWorkflow",
    "draftRewriteWorkflow",
    "roomCheckpoint",
    "roomScheduleWorkflow",
    "routineFireWorkflow",
    "toolOperationsWorkflow",
  ]);
});

// fails if: a worker with the meeting bot loses a workflow of the others, or does not take a call's (#1070)
it("a worker with the meeting bot registers every workflow and a call's", () => {
  expect(readFileSync(callWorkflowsPath, "utf8")).toContain('export * from "./index.ts";');
  expect(exported(callWorkflowsPath)).toEqual(["callSessionWorkflow"]);
});

// fails if: a worker without the meeting bot loads the workflows of calls, from source or from the image's bundle
it("picks the workflows with a call's only for a worker with the meeting bot, bundled or from source", () => {
  const dir = mkdtempSync(join(tmpdir(), "run-worker-bundles-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const url = pathToFileURL(`${dir}/`);

  expect(workflowsFor(false, url)).toEqual({ workflowsPath });
  expect(workflowsFor(true, url)).toEqual({ workflowsPath: callWorkflowsPath });
  writeFileSync(join(dir, "workflow-bundle.js"), "");
  writeFileSync(join(dir, "workflow-bundle-calls.js"), "");
  expect(workflowsFor(false, url)).toEqual({ workflowBundle: { codePath: join(dir, "workflow-bundle.js") } });
  expect(workflowsFor(true, url)).toEqual({ workflowBundle: { codePath: join(dir, "workflow-bundle-calls.js") } });
});
