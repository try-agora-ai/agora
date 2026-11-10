import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { maintainRoomMemory, publishRoomCheckpoint } from "../memory/index.ts";
import { postMessage } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { buildRunContext } from "./run-context.ts";

// fails if: B is empty after publication, or C repeats messages already covered by the snapshot
it("sends the Room snapshot in B and only the uncovered literal conversation in C", async () => {
  const deps = { ...makeTestDeps(), agentRuntime: new FakeAgentRuntime() };
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@test.test", name: "Ada" },
    "Old conversation to summarize",
  );
  const actor = { type: "room_memory" as const, workspaceId: owner.workspaceId, roomId };
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: requestSeq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Goal: resume beta planning.", sourceSeqs: [requestSeq] }));
  await publishRoomCheckpoint(deps, actor, requestSeq);
  const posted = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: "@Atlas continue here",
    mentions: [{ type: "agent", id: agentId }],
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const queued = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!queued[0]) throw new Error("Missing Run");
  const result = await buildRunContext(deps, owner, { runId: queued[0].runId, contextTokens: 10_000 });
  if (!result.ok) throw new Error(result.error.code);
  expect(result.value.prompt.memory.join(" ")).toContain(`covers through #${requestSeq}`);
  expect(result.value.messages.join(" ")).toContain("continue here");
  expect(result.value.messages.join(" ")).not.toContain("Old conversation to summarize");
  expect(result.value.contextBandTokens.snapshot).toBeGreaterThan(0);
  expect(result.value.contextBandTokens.snapshot).toBeLessThanOrEqual(3500);
});
