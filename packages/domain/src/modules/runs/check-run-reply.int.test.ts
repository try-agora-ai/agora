import { expect, it } from "vitest";
import { OutputCheckerError } from "../../ports/output-checker.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeOutputChecker } from "../../testing/fakes/output-checker.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { changeRunState } from "./change-run-state.ts";
import { checkRunReply } from "./check-run-reply.ts";
import type { RetrievedSource } from "./citations.ts";
import { listOutputChecks } from "./list-output-checks.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #302: the Output Checker's verdict on a run's posted reply, in the log of audit of the run's workspace (ADR-0052).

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
  return { owner, runId: queued.runId };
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
