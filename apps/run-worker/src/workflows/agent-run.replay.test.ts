import { readFileSync } from "node:fs";
import { Worker } from "@temporalio/worker";
import { expect, it } from "vitest";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";

// #37: the Run Worker is deployed on staging (#189), so a run open at a deploy replays its history on the new code.
// Each history was recorded by the run's workflow as development had it before #37 (89e301b), on Temporal's
// development server, with `historyToJSON` of the SDK: a reply posted, a refusal of the provider, and the workflow
// cancelled during the model's turn. The current code must replay each one without a nondeterminism error
// (`patched("run-outcomes-37")`).

const histories = ["agent-run-posted", "agent-run-model-refused", "agent-run-cancelled"];

// fails if: a change to the run's workflow without `patched()` breaks the runs started before it
it.each(histories)("the history %s, recorded before #37, replays on the current workflow", async (name) => {
  const history = JSON.parse(
    readFileSync(new URL(`./histories/before-37/development-89e301b/${name}.json`, import.meta.url), "utf8"),
  );

  const replayed = Worker.runReplayHistory(
    { workflowsPath, interceptors: { workflowModules: workflowInterceptorModules } },
    history,
  );

  await expect(replayed).resolves.toBeUndefined();
});
