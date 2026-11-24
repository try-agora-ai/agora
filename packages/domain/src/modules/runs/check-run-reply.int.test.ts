import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { OutputCheckerError } from "../../ports/output-checker.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeOutputChecker } from "../../testing/fakes/output-checker.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { usageCostBySource } from "../billing/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { checkRunReply } from "./check-run-reply.ts";
import type { RetrievedSource } from "./citations.ts";
import { listOutputChecks } from "./list-output-checks.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #302: the Output Checker's verdict on a run's posted reply, in the log of audit of the run's workspace (ADR-0057).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@other.test", name: "Bea" };

const canary = "zzcanary";
const plan: RetrievedSource = {
  ref: "k3x",
  sourceKind: "notion",
  title: "Launch plan",
  sourceUrl: "https://www.notion.so/acme/launch-plan",
  fileId: null,
  snippet: `We ship on Friday ${canary}-chunk.`,
  documentId: "page-launch-plan",
  dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
};
const text = `We ship on Friday ${canary}-reply :cite[k3x].`;

/** A run of `person`'s request in their own workspace, its reply posted with `plan`. */
async function postedRun(deps: TestDeps, person: typeof ada) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, person);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const posted = await postRunReply(deps, owner, { runId: queued.runId, text, sources: [plan] });
  if (!posted.ok) throw new Error(posted.error.code);
  return { owner, roomId, runId: queued.runId };
}

const input = (runId: string, lastAttempt = true) => ({ runId, text, sources: [plan], timeoutMs: 1_000, lastAttempt });

// fails if: the step, run again after it recorded (a retried activity), writes a second verdict for the run
it("a run's verdict is recorded once, however many times its step runs", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const outputChecker = new FakeOutputChecker()
    .willReturn({ verdict: "supported", score: 0.8 })
    .willReturn({ verdict: "unsupported", score: 0.1 });

  const first = await checkRunReply({ ...deps, outputChecker }, owner, input(runId));
  const again = await checkRunReply({ ...deps, outputChecker }, owner, input(runId));

  expect(first).toEqual({
    ok: true,
    value: { type: "output_check.passed", score: 0.8, latencyMs: 0, reason: null, recorded: true },
  });
  expect(again).toEqual({
    ok: true,
    value: { type: "output_check.flagged", score: 0.1, latencyMs: 0, reason: null, recorded: false },
  });
  expect(await listOutputChecks(deps, owner, { runId })).toEqual([
    { type: "output_check.passed", score: 0.8, latencyMs: 0, reason: null },
  ]);
});

// fails if: a failure before the last attempt is written, so the retry that answers finds the run judged already
it("a failure is recorded only on the last attempt", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const outputChecker = new FakeOutputChecker()
    .willFail(new OutputCheckerError("The classifier failed with status 503"))
    .willReturn({ verdict: "supported", score: 0.7 });

  const first = await checkRunReply({ ...deps, outputChecker }, owner, input(runId, false));
  const second = await checkRunReply({ ...deps, outputChecker }, owner, input(runId, true));

  expect(first).toEqual({
    ok: true,
    value: { type: "output_check.failed", score: null, latencyMs: 0, reason: "error", recorded: false },
  });
  expect(second.ok && second.value.recorded).toBe(true);
  expect(await listOutputChecks(deps, owner, { runId })).toEqual([
    { type: "output_check.passed", score: 0.7, latencyMs: 0, reason: null },
  ]);
});

// fails if: a run of another workspace can be judged, or its verdict read, from this one
it("a run of another workspace is not found, and its verdict is not read", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const other = await postedRun(deps, bea);
  const outputChecker = new FakeOutputChecker().willReturn({ verdict: "supported", score: 0.9 });

  const crossed = await checkRunReply({ ...deps, outputChecker }, other.owner, input(runId));
  await checkRunReply(
    { ...deps, outputChecker: new FakeOutputChecker().willReturn({ verdict: "supported", score: 0.6 }) },
    owner,
    input(runId),
  );

  expect(crossed).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(outputChecker.calls).toEqual([]);
  expect(await listOutputChecks(deps, other.owner, { runId })).toEqual([]);
  expect(await listOutputChecks(deps, owner, { runId })).toEqual([
    { type: "output_check.passed", score: 0.6, latencyMs: 0, reason: null },
  ]);
});

// fails if: the classifier does not get the reply as the Room shows it and the chunks, or the reply or a chunk reaches
// a log line (ADR-0014)
it("the classifier gets the reply and the chunks, and no log line carries either", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const outputChecker = new FakeOutputChecker()
    .willFail(new OutputCheckerError(`The classifier said ${canary}`))
    .willReturn({ verdict: "supported", score: 0.9 });

  await checkRunReply({ ...deps, outputChecker }, owner, input(runId, false));
  await checkRunReply({ ...deps, outputChecker }, owner, input(runId, true));

  expect(outputChecker.calls).toEqual([
    { reply: `We ship on Friday ${canary}-reply :cite[1].`, sources: [`We ship on Friday ${canary}-chunk.`] },
    { reply: `We ship on Friday ${canary}-reply :cite[1].`, sources: [`We ship on Friday ${canary}-chunk.`] },
  ]);
  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("output check"));
  expect(lines.map((line) => line.msg)).toEqual(["output check failed, trying again", "output check recorded"]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(canary);
});

// fails if: the database takes an entry without a field its type needs, which listOutputChecks then cannot read
it("the database refuses a verdict without its score or latency, and a failure without its reason", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await postedRun(deps, ada);
  // One run per entry, so the unique verdict per run does not refuse the second and third first; run_id has no
  // foreign key (rooms.schema.ts).
  const insert = (type: string, run: string, score: number | null, latencyMs: number | null, reason: string | null) =>
    testWorker()
      .db.$client.query(
        `insert into audit_entry (id, workspace_id, type, actor_id, room_id, run_id, score, latency_ms, reason, created_at)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, now())`,
        [owner.workspaceId, type, owner.userId, roomId, run, score, latencyMs, reason],
      )
      .then(
        () => "inserted",
        (error: { code?: string }) => error.code,
      );

  const refused = [
    await insert("output_check.passed", runId, null, 120, null),
    await insert("output_check.flagged", randomUUID(), 0.2, null, null),
    await insert("output_check.failed", randomUUID(), null, 120, null),
  ];

  expect(refused).toEqual(["23514", "23514", "23514"]);
  expect(await listOutputChecks(deps, owner, { runId })).toEqual([]);
});

/** #1338: a check whose call cost 2,000 tokens in and 10 out on GPT-4.1, US$ 0.00408. */
const USAGE = {
  inputTokens: 2000,
  outputTokens: 10,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 2010,
  costUsd: 0.00408,
  billingPath: "api" as const,
  priceVersion: "2026-11-24",
};

// fails if: the check's call writes no usage event, writes two for the same attempt, carries what the reply or its
// sources say, or is seen from another workspace
it("each call of the check is one usage event of the run's workspace, once per attempt, without what was said", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const other = await postedRun(deps, bea);
  const outputChecker = new FakeOutputChecker()
    .willReturn({ verdict: "supported", score: 0.8, usage: USAGE })
    .willReturn({ verdict: "supported", score: 0.8, usage: USAGE })
    .willReturn({ verdict: "supported", score: 0.8, usage: USAGE });

  await checkRunReply({ ...deps, outputChecker }, owner, { ...input(runId), attempt: "wf-1:act-9:1" });
  await checkRunReply({ ...deps, outputChecker }, owner, { ...input(runId), attempt: "wf-1:act-9:1" });
  await checkRunReply({ ...deps, outputChecker }, owner, { ...input(runId), attempt: "wf-1:act-9:2" });

  expect(await usageCostBySource(deps, owner, { since: new Date(0) })).toEqual([
    { source: "output_checker", events: 2, costMicroUsd: 8160, millicredits: 2448 },
  ]);
  expect(await usageCostBySource(deps, other.owner, { since: new Date(0) })).toEqual([]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(canary);
});

// fails if: a check whose answer was refused, which the provider charged, writes no usage event (#1338)
it("a refused check is still a usage event", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await postedRun(deps, ada);
  const refused = Object.assign(new OutputCheckerError("The Output Checker's model refused to answer"), {
    usage: USAGE,
  });
  const outputChecker = new FakeOutputChecker().willFail(refused);

  await checkRunReply({ ...deps, outputChecker }, owner, { ...input(runId), attempt: "wf-1:act-9:1" });

  expect(await usageCostBySource(deps, owner, { since: new Date(0) })).toEqual([
    { source: "output_checker", events: 1, costMicroUsd: 4080, millicredits: 1224 },
  ]);
});
