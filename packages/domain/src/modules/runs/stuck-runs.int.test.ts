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
  await changeRunState(deps, second.owner, { runId: done?.runId ?? "", status: "done", outcome: "held" });

  const tooSoon = await reportStuckRuns(
    { ...deps, clock: { now: () => new Date("2026-01-01T00:09:59.000Z") } },
    { stuckAfterMs: 600_000 },
  );
  const late = await reportStuckRuns(
    { ...deps, clock: { now: () => new Date("2026-01-01T00:10:01.000Z") } },
    { stuckAfterMs: 600_000 },
  );

  expect(tooSoon.reported).toBe(0);
  expect(late.reported).toBe(2);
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

// fails if: a sweep reports only the oldest page of stuck runs, so the ones after it are never reported while the
// first ones stay stuck, or a sweep reports again a run an earlier one reported
it("every one of 101 stuck runs is reported once, and the next sweep reports only the run that got stuck since", async () => {
  const deps = makeTestDeps(); // its clock stays at 2026-01-01T00:00:00Z: every run below is created then
  const acme = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, acme.owner, {
    roomId: acme.roomId,
    triggerSeq: acme.requestSeq,
    agentIds: [acme.agentId],
  });
  // The other 100 runs in one statement, copies of the first for later messages, as 100 more queueRuns would leave
  // them. Written directly because the 100 calls took this test past Vitest's limit under load; what is under test
  // is the sweep's paging, not the writer, and the first run still goes through queueRuns.
  const copies = await deps.db.$client.query<{ id: string }>(
    `insert into run (id, workspace_id, room_id, agent_id, agent_version_id, trigger_seq, requested_by, status, created_at)
     select gen_random_uuid(), workspace_id, room_id, agent_id, agent_version_id, trigger_seq + n, requested_by,
       status, created_at
     from run, generate_series(1, 100) as n where run.id = $1
     returning id`,
    [queued?.runId],
  );
  const at = (iso: string) => ({ ...deps, clock: { now: () => new Date(iso) } });

  const first = await reportStuckRuns(at("2026-01-01T00:10:01.000Z"), { stuckAfterMs: 600_000 });
  const second = await reportStuckRuns(at("2026-01-01T00:11:01.000Z"), { stuckAfterMs: 600_000, after: first.after });
  const [late] = await queueRuns(at("2026-01-01T00:05:00.000Z"), acme.owner, {
    roomId: acme.roomId,
    triggerSeq: 2_000,
    agentIds: [acme.agentId],
  });
  const third = await reportStuckRuns(at("2026-01-01T00:15:01.000Z"), { stuckAfterMs: 600_000, after: second.after });

  expect(copies.rowCount).toBe(100);
  expect([first.reported, second.reported, third.reported]).toEqual([101, 0, 1]);
  const alerted = deps.logger.lines.filter((line) => line.msg === "run stuck").map((line) => line.runId);
  expect(alerted).toHaveLength(102);
  expect(new Set(alerted)).toEqual(
    new Set([queued?.runId, ...copies.rows.map((row) => row.id), late?.runId].map((runId) => `run_${runId}`)),
  );
});
