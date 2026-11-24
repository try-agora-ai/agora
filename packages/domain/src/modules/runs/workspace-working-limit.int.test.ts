import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgents } from "../../testing/runs.ts";
import { grantCredits, setWorkspacePlan } from "../billing/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { startRunWorking } from "./start-run-working.ts";
import { stopRun } from "./stop-run.ts";

// #1369 (ADR-0164): with the switch on and a plan of its own, at most `workspaceMaxWorkingRuns` Runs of a workspace
// work at once; the others stay queued and start once one ends.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

const LIMITED = { enforcement: "on" as const, runReserveMillicredits: 5_000, workspaceMaxWorkingRuns: 2 };
const NAMES = ["Atlas", "Iris", "Orion", "Vega"];

async function withCredits(deps: TestDeps, owner: AuthContext) {
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  const granted = await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 1_000_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  if (!granted.ok) throw new Error(granted.error.code);
}

/** Four agents in the workspace's Room, each with a Run queued for the same message. */
async function fourQueuedRuns(deps: TestDeps, account: typeof ada, credits = true) {
  const setup = await roomWithAgents(deps, account, NAMES);
  if (credits) await withCredits(deps, setup.owner);
  const runs = await queueRuns(deps, setup.owner, {
    roomId: setup.roomId,
    triggerSeq: setup.requestSeq,
    agentIds: setup.agentIds,
  });
  return { owner: setup.owner, roomId: setup.roomId, runIds: runs.map((run) => run.runId) };
}

async function startAll(deps: TestDeps, owner: AuthContext, runIds: string[]) {
  const started = await Promise.all(runIds.map((runId) => startRunWorking(deps, owner, { runId })));
  return started.map((result) => {
    if (!result.ok) throw new Error(result.error.code);
    return result.value.removed ? "removed" : result.value.waiting ? "waiting" : "working";
  });
}

// fails if: two starts at once both see a free place and more Runs than the limit work in the workspace
it("four Runs starting at once with room for two: exactly two work, the other two wait queued", async () => {
  const deps = makeTestDeps({ billing: LIMITED });
  const { owner, runIds } = await fourQueuedRuns(deps, ada);

  const outcomes = await startAll(deps, owner, runIds);

  expect(outcomes.filter((outcome) => outcome === "working")).toHaveLength(2);
  expect(outcomes.filter((outcome) => outcome === "waiting")).toHaveLength(2);
  expect(deps.logger.lines.filter((line) => line.msg === "run start deferred")).toHaveLength(2);
});

// fails if: a waiting Run never gets the place a Run that ended gave back, or a waiting start moved the Run anyway
it("a waiting Run starts once a working Run of the workspace ends", async () => {
  const deps = makeTestDeps({ billing: LIMITED });
  const { owner, runIds } = await fourQueuedRuns(deps, ada);
  const [first = "", second = "", third = ""] = runIds;
  expect(await startAll(deps, owner, [first, second])).toEqual(["working", "working"]);
  expect(await startAll(deps, owner, [third])).toEqual(["waiting"]);

  const ended = await changeRunState(deps, owner, { runId: first, status: "done", outcome: "agent_not_in_room" });
  if (!ended.ok) throw new Error(ended.error.code);

  expect(await startAll(deps, owner, [third])).toEqual(["working"]);
});

// fails if: the limit holds a workspace in shadow (switch off, or the internal plan)
it("with the switch off, or on the internal plan, every Run starts", async () => {
  const off = makeTestDeps({ billing: { ...LIMITED, enforcement: "off" } });
  const acme = await fourQueuedRuns(off, ada);
  const internal = makeTestDeps({ billing: LIMITED });
  const globex = await fourQueuedRuns(internal, bea, false);

  expect(await startAll(off, acme.owner, acme.runIds)).toEqual(["working", "working", "working", "working"]);
  expect(await startAll(internal, globex.owner, globex.runIds)).toEqual(["working", "working", "working", "working"]);
});

// fails if: Runs working in another workspace take this workspace's places
it("the Runs working in another workspace do not count", async () => {
  const deps = makeTestDeps({ billing: LIMITED });
  const acme = await fourQueuedRuns(deps, ada);
  const globex = await fourQueuedRuns(deps, bea);
  await startAll(deps, globex.owner, globex.runIds.slice(0, 2));

  expect(await startAll(deps, acme.owner, acme.runIds.slice(0, 2))).toEqual(["working", "working"]);
});

// fails if: a Run a person removed from the queue while it waited for a place is told to wait again, so its workflow
// keeps asking until a place frees instead of ending removed
it("a waiting Run removed from the queue is answered removed, even with the workspace at its limit", async () => {
  const deps = makeTestDeps({ billing: { ...LIMITED, workspaceMaxWorkingRuns: 1 } });
  const { owner, roomId, runIds } = await fourQueuedRuns(deps, ada);
  const [first = "", second = ""] = runIds;
  expect(await startAll(deps, owner, [first, second])).toEqual(["working", "waiting"]);

  const stopped = await stopRun(deps, owner, { roomId, runId: second, eventId: randomUUID() });
  if (!stopped.ok) throw new Error(stopped.error.code);

  expect(await startAll(deps, owner, [second])).toEqual(["removed"]);
});
