import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the model does not get the run's context, the reply does not come back whole, or its text is logged
it("the agent runtime gets the run's context, and the reply comes back with its usage; only ids and usage are logged", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas the secret is 42");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("A reply nobody may log", {
    inputTokens: 30,
    outputTokens: 12,
    totalTokens: 42,
    costUsd: 0.0001,
  });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    signal: new AbortController().signal,
  });

  expect(agentRuntime.calls).toEqual([
    { systemPrompt: "Answer in one sentence.", model: "test-small", messages: ["[Ada]: @Atlas the secret is 42"] },
  ]);
  expect(reply).toEqual({
    ok: true,
    value: {
      text: "A reply nobody may log",
      usage: {
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 42,
        costUsd: 0.0001,
      },
    },
  });
  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("nobody may log");
  expect(logged).not.toContain("secret is 42");
  expect(deps.logger.lines.find((line) => line.msg === "run reply generated")).toMatchObject({
    runId: `run_${run?.runId}`,
    model: "test-small",
    totalTokens: 42,
    costUsd: 0.0001,
  });
});
