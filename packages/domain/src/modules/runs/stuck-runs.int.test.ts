import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { reportStuckRuns } from "./stuck-runs.ts";

// #18, observability: a run left in queued or working longer than a set time raises an alert.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// fails if: a run stuck in queued or working is not reported, or a finished or recent one is
it("runs queued or working for longer than the limit are reported, from every workspace; done and recent ones are not", async () => {
  const deps = makeTestDeps(); // its clock stays at 2026-01-01T00:00:00Z: every run below is created then
  const acme = await roomWithAgent(deps, ada);
  const globex = await roomWithAgent(deps, linus);
  const [queued] = await queueRuns(deps, acme.owner, {
    roomId: acme.roomId,
    triggerSeq: acme.requestSeq,
    agentIds: [acme.agentId],
  });
  const [working] = await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: [globex.agentId],
  });
  await changeRunState(deps, globex.owner, { runId: working?.runId ?? "", status: "working" });
  const second = await roomWithAgent(deps, { ...ada, subject: "google-ada-2", email: "ada2@acme.test" });
  const [done] = await queueRuns(deps, second.owner, {
    roomId: second.roomId,
    triggerSeq: second.requestSeq,
    agentIds: [second.agentId],
  });
  await changeRunState(deps, second.owner, { runId: done?.runId ?? "", status: "working" });
  await changeRunState(deps, second.owner, { runId: done?.runId ?? "", status: "done" });

  const tooSoon = await reportStuckRuns(
    { ...deps, clock: { now: () => new Date("2026-01-01T00:09:59.000Z") } },
    { stuckAfterMs: 600_000 },
  );
  const late = await reportStuckRuns(
    { ...deps, clock: { now: () => new Date("2026-01-01T00:10:01.000Z") } },
    { stuckAfterMs: 600_000 },
  );

  expect(tooSoon).toBe(0);
  expect(late).toBe(2);
  const alerts = deps.logger.lines.filter((line) => line.msg === "run stuck");
  // Both were created at the same instant: their order between them is not part of the behavior.
  const byStatus = alerts
    .map((line) => [line.level, line.runId, line.status])
    .sort((a, b) => String(a[2]).localeCompare(String(b[2])));
  expect(byStatus).toEqual([
    ["warn", `run_${queued?.runId}`, "queued"],
    ["warn", `run_${working?.runId}`, "working"],
  ]);
});
