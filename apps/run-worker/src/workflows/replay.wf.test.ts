import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { historyFromJSON } from "@temporalio/common/lib/proto-utils.js";
import { type ReplayWorkerOptions, Worker } from "@temporalio/worker";
import { expect, it } from "vitest";
import { workflowInterceptorModules, workflowsPath } from "../worker.ts";

// #22 (the founder's decision 1 on #8): the histories recorded with and without Temporal's OpenTelemetry interceptors
// replay against the workflows as they are now, with the interceptors on, as the worker runs, and off. A change to a
// workflow that breaks a run already open fails here; `bun run histories:record` records new ones when a change is
// meant to change the history (a `patched()` keeps the old ones replaying).

const HISTORIES = fileURLToPath(new URL("./histories/", import.meta.url));

/** Every recorded history, as `<mode>/<file>`. */
const recorded = readdirSync(HISTORIES, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".json"))
  .sort();

async function* histories() {
  for (const path of recorded) {
    yield { workflowId: path, history: historyFromJSON(JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8"))) };
  }
}

/** The histories that fail to replay with `options`, with why. */
async function failures(options: ReplayWorkerOptions): Promise<string[]> {
  const failed: string[] = [];
  for await (const result of Worker.runReplayHistories(options, histories())) {
    if (result.error) failed.push(`${result.workflowId}: ${result.error.message}`);
  }
  return failed;
}

// fails if: the folder of histories lost a recording, so the replay would pass with nothing to replay
it("the histories of the schedule, of the queue and of a run's endings are recorded with and without the interceptors", () => {
  const modes = ["with-interceptors", "without-interceptors"];
  const before37 = [
    "agent-queue",
    "agent-run-limit-reached",
    "agent-run-model-refused",
    "agent-run-posted",
    "agent-run-requester-lost-access",
  ];
  const before305 = ["agent-run-cancelled", ...before37.slice(1, 3), "agent-run-posted-cited", ...before37.slice(3)];
  const before383 = [
    "agent-queue-continued",
    ...before37.slice(0, 1),
    "agent-run-cancelled",
    // #308: a reply citing outside the Room's slices at every post, past the redos, ending held_by_gate.
    "agent-run-citation-held",
    ...before37.slice(1, 3),
    // #305: redone twice, before a tool and at the post, then posted; and redone past the redos, ending failed.
    "agent-run-permissions-changed",
    "agent-run-permissions-redone",
    // #302: a reply posted with sources, then the Output Checker's step.
    "agent-run-posted-cited",
    ...before37.slice(3),
  ];
  // #383: every run now enters through the Room's schedule, which continues as new with a run working and two waiting.
  const beforeCheck = ["room-schedule-continued", "room-schedule"];
  // #383, the review's first round: and, continued as new, finds by its check a run terminated after it continued.
  const now = [...before383.slice(2), "room-schedule-checked", ...beforeCheck];
  expect(recorded).toEqual([
    // #196: the queue continued as new with two runs waiting, as development had it at 1fa8fcb, before the state
    // carried each run's trace: the queue now takes that state as it was.
    ...modes.map((mode) => `before-196/${mode}/agent-queue-continued.json`),
    // #302: a reply posted with sources, by the runs' workflow as development had it before `patched("output-check-302")`:
    // it ended at the post, and replays without the Output Checker's step.
    ...modes.map((mode) => `before-302/${mode}/agent-run-posted-cited.json`),
    // #305: the runs' workflow as development had it before `patched("permissions-gate-305")`, #302's step included,
    // kept replaying.
    ...modes.flatMap((mode) => before305.map((name) => `before-305/${mode}/${name}.json`)),
    // #308: the runs' workflow as development had it before `patched("citation-gate-308")`: the posts by
    // `postGatedReplyV2` and the redos begun by `beginGeneration`, kept replaying.
    ...modes.flatMap((mode) =>
      ["permissions-changed", "permissions-redone", "posted-cited", "posted"].map(
        (name) => `before-308/${mode}/agent-run-${name}.json`,
      ),
    ),
    // #37: the runs' workflow as development had it before #37's `patched("run-outcomes-37")`, kept replaying.
    ...["agent-run-cancelled", "agent-run-model-refused", "agent-run-posted"].map(
      (name) => `before-37/development-89e301b/${name}.json`,
    ),
    ...modes.flatMap((mode) => before37.map((name) => `before-37/${mode}/${name}.json`)),
    // #383: the agent's queue and the runs it started, as development had them before the Room's schedule: the queue
    // stays registered for the executions still open, and a run it started tells no schedule when it ends.
    ...modes.flatMap((mode) => before383.map((name) => `before-383/${mode}/${name}.json`)),
    // #305, the review's first round: the posts through the gate before `patched("post-generation-version-305")`,
    // which posted with the run's version, kept replaying.
    ...modes.flatMap((mode) =>
      ["permissions-changed", "permissions-redone", "posted"].map(
        (name) => `before-post-version/${mode}/agent-run-${name}.json`,
      ),
    ),
    // #383, the review's first round: the Room's schedule before `patched("room-schedule-check-383")`, which set no
    // timer to check the runs it no longer hears ending, kept replaying.
    ...modes.flatMap((mode) => beforeCheck.map((name) => `before-schedule-check/${mode}/${name}.json`)),
    ...modes.flatMap((mode) => now.map((name) => `${mode}/${name}.json`)),
  ]);
});

// fails if: a change to a workflow, or to the interceptors' version, makes a history recorded before fail to replay
it("every recorded history replays with the interceptors on, as the worker runs", async () => {
  expect(await failures({ workflowsPath, interceptors: { workflowModules: workflowInterceptorModules } })).toEqual([]);
});

// fails if: turning the interceptors off would break a workflow already open (the investigation of #8 says it does not)
it("every recorded history replays with the interceptors off", async () => {
  expect(await failures({ workflowsPath })).toEqual([]);
});

// fails if: the interceptor moves apart from the SDK, or floats with a range: its histories are only proved for the
// version they were recorded with
it("the OpenTelemetry interceptor is pinned to the version of Temporal's SDK", () => {
  const root: { workspaces: { catalog: Record<string, string> } } = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../../package.json", import.meta.url)), "utf8"),
  );
  const catalog = root.workspaces.catalog;
  expect(catalog["@temporalio/interceptors-opentelemetry-v2"]).toMatch(/^\d+\.\d+\.\d+$/);
  expect(catalog["@temporalio/interceptors-opentelemetry-v2"]).toBe(catalog["@temporalio/workflow"]);
  expect(catalog["@temporalio/worker"]).toBe(catalog["@temporalio/workflow"]);
});
