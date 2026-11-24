import { generateRunReply, queueRuns } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { runUsageProfileCommand, USAGE } from "./usage-profile-command.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the operator cannot read the typical Run of a workspace by model from its usage events (#1321)
it("the operator reads, by model, the Runs, the calls and each call's average tokens of a workspace", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const agentRuntime = new FakeAgentRuntime().willWork(2, "Done.", {
    inputTokens: 900,
    cacheReadTokens: 300,
    outputTokens: 80,
    reasoningTokens: 20,
    costUsd: 0.001,
  });
  await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run.runId,
    contextTokens: 100_000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    unknownUsageCalls: 0,
    onSpent: () => undefined,
    onProgress: () => undefined,
    signal: new AbortController().signal,
    usageEvents: { attempt: "wf:1:1", multiplier: 3 },
  });

  expect(await runUsageProfileCommand(deps, [`workspace_${owner.workspaceId}`])).toEqual({
    ok: true,
    output: [
      "model\truns\tcalls\tunknown_calls\tavg_input\tavg_cache_read\tavg_cache_write\tavg_output\tavg_reasoning",
      "test-small\t1\t2\t0\t900\t300\t0\t80\t20",
    ].join("\n"),
  });
  expect(await runUsageProfileCommand(deps, [`workspace_${owner.workspaceId}`, "2999-01-01T00:00:00.000Z"])).toEqual({
    ok: true,
    output: "model\truns\tcalls\tunknown_calls\tavg_input\tavg_cache_read\tavg_cache_write\tavg_output\tavg_reasoning",
  });
});

// fails if: a mistyped command reads something instead of showing how to use it
it.each([
  [[]],
  [["0199a000-0000-7000-8000-000000000000"]],
  [["workspace_0199a000-0000-7000-8000-000000000000", "yesterday"]],
  [["workspace_0199a000-0000-7000-8000-000000000000", "2026-11-01", "extra"]],
])("%j shows the usage", async (args) => {
  const deps = makeTestDeps();

  expect(await runUsageProfileCommand(deps, args)).toEqual({ ok: false, output: USAGE });
});
