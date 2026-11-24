import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { debitRunCall, findCreditBalance, setWorkspacePlan } from "../billing/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { settleEndedRun } from "./settle-run-credits.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

/** A Run of a Starter workspace (10,000 credits), admitted, working, with one call debited: 30 credits. */
async function workedRun(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  await setWorkspacePlan(deps, owner, { plan: "starter", actor: "operator:test" });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (run?.status !== "queued") throw new Error("the run was not admitted");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  await debitRunCall(deps, owner, {
    runId: run.runId,
    agentId,
    roomId,
    requestedBy: owner.userId,
    model: "test-small",
    attempt: "wf-1:act-1:1",
    call: 1,
    multiplier: 3,
    usage: {
      known: true,
      inputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 10,
      reasoningTokens: 0,
      costMicroUsd: 100_000,
      priceVersion: "2026-11-24",
      billingPath: "api",
    },
  });
  return { owner, runId: run.runId };
}

// fails if: a Run that failed because of the provider keeps its debit, or its reservation is held after its end
it("a Run that failed because of the provider gets its debits back and its reservation released", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, runId } = await workedRun(deps);
  await endRunWithoutReply(deps, owner, { runId, outcome: "model_unavailable" });

  await settleEndedRun(deps, owner, { runId });
  await settleEndedRun(deps, owner, { runId });

  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 10_000_000,
    reservedMillicredits: 0,
  });
});

// fails if: a Run stopped at one of its limits is refunded, or a Run still working is settled
it("a Run stopped at a limit keeps its debits, and one still working holds its reservation", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, runId } = await workedRun(deps);

  await settleEndedRun(deps, owner, { runId });
  const working = await findCreditBalance(deps, owner);
  await endRunWithoutReply(deps, owner, { runId, outcome: "step_limit" });
  await settleEndedRun(deps, owner, { runId });

  expect(working).toMatchObject({ availableMillicredits: 9_965_000, reservedMillicredits: 5_000 });
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 9_970_000,
    reservedMillicredits: 0,
  });
});
