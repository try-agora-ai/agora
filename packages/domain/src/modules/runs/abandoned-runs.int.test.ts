import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { failAbandonedRuns } from "./abandoned-runs.ts";
import { changeRunState } from "./change-run-state.ts";
import { getWorkspaceRun } from "./get-workspace-run.ts";
import { queueRuns } from "./queue-runs.ts";
import { reportStuckRuns } from "./stuck-runs.ts";

// #1116: a run left in working past the limit (its workflow lost, on staging for a month) ends failed, and the alert
// at the worker's start stops naming it.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const WEEK_MS = 7 * 86_400_000;

// fails if: a run working past the limit stays working, ends without a reason the Runs show, loses the Room's events,
// is still reported stuck by a worker that starts again, or a recent or queued run, or another workspace's, is touched
it("a run working past the limit ends failed with timeout, keeps its Room's events and is no longer reported stuck", async () => {
  const deps = makeTestDeps(); // its clock stays at 2026-01-01T00:00:00Z: the old runs below are created then
  const at = (iso: string) => ({ ...deps, clock: { now: () => new Date(iso) } });
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, linus);
  const [old] = await queueRuns(deps, acme.owner, {
    roomId: acme.roomId,
    triggerSeq: acme.requestSeq,
    agentIds: [acme.agentId],
  });
  await changeRunState(deps, acme.owner, { runId: old?.runId ?? "", status: "working" });
  const [queued] = await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: [globex.agentId],
  });
  const [recent] = await queueRuns(at("2026-01-31T00:00:00.000Z"), globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq + 1_000,
    agentIds: [globex.agentId],
  });
  await changeRunState(at("2026-01-31T00:00:00.000Z"), globex.owner, { runId: recent?.runId ?? "", status: "working" });
  const eventsBefore = await listRoomEvents(deps, acme.owner, { roomId: acme.roomId, limit: 50 });

  const failed = await failAbandonedRuns(at("2026-02-01T00:00:00.000Z"), { workingForMs: WEEK_MS });
  // A worker that starts again sweeps from the beginning, with no cursor.
  const reported = await reportStuckRuns(at("2026-02-01T00:00:00.000Z"), { stuckAfterMs: 600_000 });

  expect(failed).toBe(1);
  const run = await getWorkspaceRun(deps, acme.owner, { runId: old?.runId ?? "" });
  expect(run.ok && [run.value.run.status, run.value.run.outcome]).toEqual(["failed", "timeout"]);
  const recentRun = await getWorkspaceRun(deps, globex.owner, { runId: recent?.runId ?? "" });
  expect(recentRun.ok && recentRun.value.run.status).toBe("working");
  const queuedRun = await getWorkspaceRun(deps, globex.owner, { runId: queued?.runId ?? "" });
  expect(queuedRun.ok && queuedRun.value.run.status).toBe("queued");
  const eventsAfter = await listRoomEvents(deps, acme.owner, { roomId: acme.roomId, limit: 50 });
  if (!eventsBefore.ok || !eventsAfter.ok) throw new Error("the Room's events could not be read");
  expect(eventsAfter.value.events.slice(0, eventsBefore.value.events.length)).toEqual(eventsBefore.value.events);
  const ended = eventsAfter.value.events.slice(eventsBefore.value.events.length);
  expect(ended.map((event) => [event.type, event.type === "run.state_changed" && event.payload.status])).toEqual([
    ["run.state_changed", "failed"],
  ]);
  const alerted = deps.logger.lines.filter((line) => line.msg === "run stuck").map((line) => line.runId);
  expect(reported.reported).toBe(2);
  expect(new Set(alerted)).toEqual(new Set([`run_${queued?.runId}`, `run_${recent?.runId}`]));
  const abandoned = deps.logger.lines.filter((line) => line.msg === "abandoned run failed");
  expect(abandoned.map((line) => [line.level, line.runId])).toEqual([["warn", `run_${old?.runId}`]]);
});

// fails if: the limit counts from when the run was asked for, so a run that waited in the queue past it is failed as
// soon as it begins working
it("a run asked for long ago that only just began working is left working", async () => {
  const deps = makeTestDeps(); // its clock stays at 2026-01-01T00:00:00Z: the run below is asked for then
  const at = (iso: string) => ({ ...deps, clock: { now: () => new Date(iso) } });
  const acme = await roomWithAgent(deps, ada);
  const [late] = await queueRuns(deps, acme.owner, {
    roomId: acme.roomId,
    triggerSeq: acme.requestSeq,
    agentIds: [acme.agentId],
  });
  await changeRunState(at("2026-01-31T23:00:00.000Z"), acme.owner, { runId: late?.runId ?? "", status: "working" });

  const failed = await failAbandonedRuns(at("2026-02-01T00:00:00.000Z"), { workingForMs: WEEK_MS });

  expect(failed).toBe(0);
  const run = await getWorkspaceRun(deps, acme.owner, { runId: late?.runId ?? "" });
  expect(run.ok && run.value.run.status).toBe("working");
});
