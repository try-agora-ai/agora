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
const TIMER_PROBE = fileURLToPath(new URL("../testing/timer-probe.ts", import.meta.url));
const LEGACY_WORKFLOWS = fileURLToPath(new URL("../testing/legacy-workflows.ts", import.meta.url));

/** Every recorded history, as `<mode>/<file>`. */
const recorded = readdirSync(HISTORIES, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".json"))
  .sort();

async function* histories(paths: string[]) {
  for (const path of paths) {
    yield { workflowId: path, history: historyFromJSON(JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8"))) };
  }
}

/** The histories of `paths` that fail to replay with `options`, with why. */
async function failures(options: ReplayWorkerOptions, paths = recorded): Promise<string[]> {
  const failed: string[] = [];
  // #393: legacy queue histories keep their replay coverage without registering that workflow in production.
  for (const legacy of [false, true]) {
    const selected = paths.filter((path) => path.includes("agent-queue") === legacy);
    if (selected.length === 0) continue;
    const bundle = legacy ? { ...options, workflowsPath: LEGACY_WORKFLOWS } : options;
    for await (const result of Worker.runReplayHistories(bundle, histories(selected))) {
      if (result.error) failed.push(`${result.workflowId}: ${result.error.message}`);
    }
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
  const beforeCheckAlways = ["room-schedule-checked", ...beforeCheck];
  // #383, the review's second round: and holds a run cancelled after it continued, the next run waiting from the
  // start, or sent once it continued alone.
  const beforeDeadline = [
    "room-schedule-alone",
    "room-schedule-checked",
    "room-schedule-continued",
    "room-schedule-held",
    "room-schedule",
  ];
  // #383, the review's third round: and, holding a run it does not hear ending, is woken by another agent's request
  // while it waits for its check.
  const schedule = [...beforeDeadline.slice(0, 4), "room-schedule-woken", "room-schedule"];
  // #386: two runs that wait for an approval, the second after a request the gate refused, and their schedule.
  const approvals = ["agent-run-approved-after-refusal", "agent-run-approved", "room-schedule-approvals"];
  // #387: a run stopped during the model's turn, one stopped while it waited for a decision, and one removed from
  // the queue before it started.
  const stops = ["agent-run-removed", "agent-run-stopped-awaiting", "agent-run-stopped"];
  const now = [
    ...approvals.slice(0, 2),
    ...before383.slice(2, 10),
    stops[0],
    before383[10],
    ...stops.slice(1),
    schedule[0],
    approvals[2],
    ...schedule.slice(1),
  ];
  // #387: the runs' workflow before `patched("stop-387")`; and a run of it that got a stop signal it did not act on,
  // then was cancelled, which it posts as #37 did.
  const beforeStop = ["agent-run-approved", "agent-run-cancelled", "agent-run-posted", "agent-run-stop-signalled"];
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
    // replays through the legacy test bundle, and a run it started tells no schedule when it ends.
    ...modes.flatMap((mode) => before383.map((name) => `before-383/${mode}/${name}.json`)),
    // #386, the review's first round of #447: the runs and the schedule before `patched("approval-wait-386")` and
    // `patched("room-schedule-slot-wait-386")`, which counted the grants and sent them bare; the run after a refused
    // request stays waiting for a grant that never comes, as it did, and replays so.
    ...modes.flatMap((mode) => approvals.map((name) => `before-approval-wait/${mode}/${name}.json`)),
    // #305, the review's first round: the posts through the gate before `patched("post-generation-version-305")`,
    // which posted with the run's version, kept replaying.
    ...modes.flatMap((mode) =>
      ["permissions-changed", "permissions-redone", "posted"].map(
        (name) => `before-post-version/${mode}/agent-run-${name}.json`,
      ),
    ),
    // #383, the review's second round: the schedule before `patched("room-schedule-check-always-383")`, which checked
    // only while a run waited for a place; and a run cancelled after it continued alone, the next one sent then, which
    // it waited for with no timer.
    ...modes.flatMap((mode) =>
      ["room-schedule-alone", ...beforeCheckAlways].map((name) => `before-schedule-check-always/${mode}/${name}.json`),
    ),
    // #383, the review's third round: the schedule before `patched("room-schedule-check-deadline-383")`, which waited
    // the whole interval again after every wake, kept replaying.
    ...modes.flatMap((mode) => schedule.map((name) => `before-schedule-check-deadline/${mode}/${name}.json`)),
    // #383, the review's first round: the Room's schedule before `patched("room-schedule-check-383")`, which set no
    // timer to check the runs it no longer hears ending, kept replaying.
    // #383, the review's second round: and a run cancelled after the schedule continued as new, the next one waiting
    // from the start, which it waited for with no timer.
    ...modes.flatMap((mode) =>
      [beforeCheck[0], "room-schedule-held", beforeCheck[1]].map(
        (name) => `before-schedule-check/${mode}/${name}.json`,
      ),
    ),
    "before-stop-effects/agent-run-stopped-resuming.json",
    ...modes.flatMap((mode) => beforeStop.map((name) => `before-stop/${mode}/${name}.json`)),
    ...modes.map((mode) => `local-start-520/${mode}/agent-run-posted.json`),
    ...modes.flatMap((mode) => now.map((name) => `${mode}/${name}.json`)),
  ]);
});

// fails if: a change to a workflow, or to the interceptors' version, makes a history recorded before fail to replay
it("every recorded history replays with the interceptors on, as the worker runs", async () => {
  expect(await failures({ workflowsPath, interceptors: { workflowModules: workflowInterceptorModules } })).toEqual([]);
});

// fails if: a `patched()` of the schedule's check answers true for an execution recorded before it (say,
// `patched(...) || true`): that execution, holding a run it no longer hears ending, asks for a timer where it waited
// with none. The replay alone passes: Temporal drops the timer once the run's `runFinished` cancels it (the review's
// second round), so the probe counts the timers the workflow asks for.
it.each([
  ["room-schedule-check-383", "before-schedule-check", "room-schedule-held"],
  ["room-schedule-check-always-383", "before-schedule-check-always", "room-schedule-alone"],
])("the schedule recorded before %s replays waiting with no timer", async (_, dir, name) => {
  const paths = ["with-interceptors", "without-interceptors"].map((mode) => `${dir}/${mode}/${name}.json`);
  for (const path of paths) {
    const events: Array<{ eventType: string }> = JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8")).events;
    const types = events.map(({ eventType }) => eventType.replace("EVENT_TYPE_", ""));
    // What makes the history tell the paths apart: the run held is still active once the first task is done, so the
    // schedule waits across tasks until a signal, and only then starts the next run.
    expect(types.filter((type) => type.startsWith("TIMER_"))).toEqual([]);
    expect(types.indexOf("WORKFLOW_TASK_COMPLETED")).toBeLessThan(types.indexOf("WORKFLOW_EXECUTION_SIGNALED"));
    expect(types.indexOf("WORKFLOW_EXECUTION_SIGNALED")).toBeLessThan(
      types.indexOf("START_CHILD_WORKFLOW_EXECUTION_INITIATED"),
    );
  }

  const timers: string[] = [];
  const replayed = await failures(
    {
      workflowsPath,
      interceptors: { workflowModules: [TIMER_PROBE] },
      sinks: {
        probe: {
          timer: {
            fn: (info, durationMs) => {
              timers.push(`${info.workflowId}: ${String(durationMs)}`);
            },
            callDuringReplay: true,
          },
        },
      },
    },
    paths,
  );
  expect(replayed).toEqual([]);
  expect(timers).toEqual([]);
});

/** The duration of each timer the workflow asks for, in milliseconds, replaying `paths`. */
async function timersOf(paths: string[]): Promise<number[]> {
  const timers: number[] = [];
  const replayed = await failures(
    {
      workflowsPath,
      interceptors: { workflowModules: [TIMER_PROBE] },
      sinks: {
        probe: {
          timer: {
            fn: (_, durationMs) => {
              timers.push(Number(durationMs));
            },
            callDuringReplay: true,
          },
        },
      },
    },
    paths,
  );
  expect(replayed).toEqual([]);
  return timers;
}

// fails if: `patched("room-schedule-check-deadline-383")` answers true for an execution recorded before it (say,
// `patched(...) || true`): woken while it waited for its check, that execution waited the whole interval again, and
// now would wait only what was left. Or the schedule recorded now waits the whole interval again after a wake (the
// review's third round).
it("woken while it waits for its check, the schedule recorded before the deadline waits the whole interval again, and the one recorded now what is left", async () => {
  const paths = (dir: string) =>
    ["with-interceptors", "without-interceptors"].map((mode) => `${dir}${mode}/room-schedule-woken.json`);
  for (const path of [...paths("before-schedule-check-deadline/"), ...paths("")]) {
    const events: Array<{ eventType: string }> = JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8")).events;
    const types = events.map(({ eventType }) => eventType.replace("EVENT_TYPE_", ""));
    // What makes the history tell the paths apart: a request cancels the first timer, and the second starts in a later
    // task, when part of the interval has gone.
    expect(types.filter((type) => type.startsWith("TIMER_"))).toEqual([
      "TIMER_STARTED",
      "TIMER_CANCELED",
      "TIMER_STARTED",
      "TIMER_FIRED",
    ]);
    expect(types.lastIndexOf("WORKFLOW_TASK_STARTED", types.indexOf("TIMER_CANCELED"))).toBeLessThan(
      types.lastIndexOf("WORKFLOW_TASK_STARTED", types.lastIndexOf("TIMER_STARTED")),
    );
  }

  for (const path of paths("before-schedule-check-deadline/")) expect(await timersOf([path])).toEqual([1_500, 1_500]);
  for (const path of paths("")) {
    const [first, second] = await timersOf([path]);
    expect(first).toBe(1_500);
    expect(second).toBeLessThan(1_500);
  }
});

// fails if: `patched("stop-387")` answers true for a run recorded before it (say, `patched(...) || true`): that run got a
// stop signal it did not act on, and was cancelled later; acting on it now cancels the model's turn and ends the run
// stopped, where its history goes on generating until the cancellation.
it("a run recorded before the stop, which got a stop signal, replays without acting on it", async () => {
  const paths = ["with-interceptors", "without-interceptors"].map(
    (mode) => `before-stop/${mode}/agent-run-stop-signalled.json`,
  );
  for (const path of paths) {
    const events: Array<{ eventType: string }> = JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8")).events;
    const types = events.map(({ eventType }) => eventType.replace("EVENT_TYPE_", ""));
    // What makes the history tell the paths apart: the signal comes during the model's turn, the cancellation after.
    expect(types.indexOf("WORKFLOW_EXECUTION_SIGNALED")).toBeGreaterThan(types.indexOf("ACTIVITY_TASK_STARTED"));
    expect(types.indexOf("WORKFLOW_EXECUTION_SIGNALED")).toBeLessThan(
      types.indexOf("WORKFLOW_EXECUTION_CANCEL_REQUESTED"),
    );
  }
  expect(await failures({ workflowsPath }, paths)).toEqual([]);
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

// fails if: stop-effects-387 is applied to the old history, skipping executeAction after resumeAfterDecision
it("a run recorded before the stop effect guard replays its action scheduled after the stop signal", async () => {
  // Recorded on Temporal's development server with the real activities and fake Linear, before stop-effects-387:
  // resumeAfterDecision was held at its return while a member stopped the run (#514, review round 1).
  const path = "before-stop-effects/agent-run-stopped-resuming.json";
  const history = historyFromJSON(JSON.parse(readFileSync(`${HISTORIES}${path}`, "utf8")));
  const events = history.events ?? [];
  const stoppedAt = events.findIndex((e) => e.workflowExecutionSignaledEventAttributes?.signalName === "stopRun");
  const actionAt = events.findIndex(
    (e) => e.activityTaskScheduledEventAttributes?.activityType?.name === "executeAction",
  );
  expect(stoppedAt).toBeGreaterThan(-1);
  expect(actionAt).toBeGreaterThan(stoppedAt);
  expect(await failures({ workflowsPath }, [path])).toEqual([]);
});
