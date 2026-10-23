import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { addRoomMember, postMessage, removeRoomAgent, removeRoomMember } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** A run's starting limits (#20), with nothing spent yet; what it spends is not followed here. */
const budget = {
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  onSpent: () => undefined,
  unknownUsageCalls: 0,
  onProgress: () => undefined,
};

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
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(agentRuntime.calls).toEqual([
    { systemPrompt: "Answer in one sentence.", model: "test-small", messages: ["[Ada]: @Atlas the secret is 42"] },
  ]);
  expect(reply).toEqual({
    ok: true,
    value: {
      kind: "finished",
      text: "A reply nobody may log",
      usage: {
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 42,
        costUsd: 0.0001,
      },
      spent: { steps: 1, activeMs: 0, costMicroUsd: 100 },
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

// fails if: the model is paid to answer a person who can no longer read the Room (orchestrator's decision on #19)
it("a person removed from the Room before the model's turn gets no generation, and the run says why", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await personIn(
    deps,
    owner.workspaceId,
    { subject: "google-bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const added = await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!added.ok) throw new Error(added.error.code);
  const asked = await postMessage(deps, member.auth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, member.auth, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  const agentRuntime = new FakeAgentRuntime();

  const reply = await generateRunReply({ ...deps, agentRuntime }, member.auth, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(reply).toEqual({ ok: false, error: { code: "requester_lost_access" } });
  expect(agentRuntime.calls).toEqual([]);
});

// fails if: an agent taken out of the Room is still asked to generate there
it("an agent taken out of the Room before the model's turn is not called", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const removed = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!removed.ok) throw new Error(removed.error.code);
  const agentRuntime = new FakeAgentRuntime();

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(reply).toEqual({ ok: false, error: { code: "agent_not_in_room" } });
  expect(agentRuntime.calls).toEqual([]);
});
