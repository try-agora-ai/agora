import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { readRunStart } from "./run-start.ts";

// #383: the metrics of the Room's schedule, read as a run starts working: its wait and the runs working in its Room.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

/** A run of Atlas queued in the owner's Room for the message at `seq`, moved to working. */
async function workingRun(deps: ReturnType<typeof makeTestDeps>, setup: Awaited<ReturnType<typeof roomWithAgent>>) {
  const [run] = await queueRuns(deps, setup.owner, {
    roomId: setup.roomId,
    triggerSeq: setup.requestSeq,
    agentIds: [setup.agentId],
  });
  if (!run) throw new Error("no run was queued");
  const moved = await changeRunState(deps, setup.owner, { runId: run.runId, status: "working" });
  if (!moved.ok) throw new Error(moved.error.code);
  return run.runId;
}

// fails if: the wait is not measured from when the run was asked for, or the runs working in another workspace's Room
// are counted with the Room's
it("a run's start reads how long it waited and how many runs work in its Room, not in another workspace's", async () => {
  const deps = makeTestDeps();
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, bea);
  await workingRun(deps, globex);
  const runId = await workingRun(deps, acme);
  // makeTestDeps' clock stays at 2026-01-01T00:00:00Z, when the run was asked for.
  const later = { ...deps, clock: { now: () => new Date("2026-01-01T00:00:01.500Z") } };

  expect(await readRunStart(later, acme.owner, runId)).toEqual({ waitedMs: 1500, activeInRoom: 1 });
  expect(await readRunStart(later, globex.owner, runId)).toBeUndefined();
});
