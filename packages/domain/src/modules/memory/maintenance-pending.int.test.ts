import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: ambiguous evidence is consumed by the cursor or ages out of the overlap before reevaluation
it.each([0, 25])("rechecks ambiguous sources after %i new messages without holding the cursor", async (newMessages) => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReply(JSON.stringify({ ...verdict, verdict: "ambiguous", operation: "NOOP", validFrom: undefined }));
  const first = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(first.ok && first.value.processedThroughSeq).toBe(seq);
  expect(first.ok && first.value.admitted).toBe(0);
  let throughSeq = seq;
  for (let index = 0; index < newMessages; index++) {
    const posted = await postMessage(deps, auth, {
      roomId,
      eventId: randomUUID(),
      text: `Unrelated conversation ${index}`,
    });
    if (!posted.ok) throw new Error(posted.error.code);
    throughSeq = posted.value.event.seq;
  }
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  const second = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(second.ok && second.value.admitted).toBe(1);
  expect(deps.agentRuntime.calls.at(-2)?.messages[0]).toContain(TEXT);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.statement)).toEqual([TEXT]);
  const replay = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(replay.ok && replay.value.replayed).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(4);
});

// fails if: an ambiguous source is reevaluated indefinitely and keeps spending model calls on a quiet Room
it("drops a pending source after two reevaluations with a content-free reason", async () => {
  const { deps, seq, actor, candidate, verdict } = await scenario();
  for (let pass = 0; pass < 3; pass++) {
    deps.agentRuntime
      .willReply(JSON.stringify({ candidates: [candidate] }))
      .willReply(JSON.stringify({ ...verdict, verdict: "ambiguous", operation: "NOOP" }));
    const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
    expect(result.ok && result.value.replayed).toBe(false);
  }
  const stopped = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(stopped.ok && stopped.value.replayed).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(6);
  expect(JSON.stringify(deps.logger.lines)).toContain("pending_exhausted");
  expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
});

// fails if: the fourth verified item is lost at the batch cap or replay can admit it twice
it("admits a fourth verified item on a second pass while retaining the three-item cap", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const candidates = [];
  let throughSeq = seq;
  for (const text of [
    "Aurora printing costs 11900 reais",
    "Bruno sends the final artwork by Friday",
    "The launch is scheduled on 27 November",
    "Who will arrange the merchandise shipping?",
  ]) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    throughSeq = posted.value.event.seq;
    candidates.push({ ...candidate, statement: text, evidence: [{ seq: throughSeq, quote: text }] });
  }
  deps.agentRuntime.willReply(JSON.stringify({ candidates }));
  for (const _ of candidates) deps.agentRuntime.willReply(JSON.stringify(verdict));
  const first = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(first.ok && first.value.admitted).toBe(3);
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidates[3]] })).willReply(JSON.stringify(verdict));
  const second = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(second.ok && second.value.admitted).toBe(1);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toHaveLength(4);
  expect((await maintainRoomMemory(deps, actor, { throughSeq })).ok).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(7);
});

// fails if: concurrent reevaluation of the same pending state appends two admissions or overwrites a consumed pending queue
it("serializes two quiet-Room reevaluations of the same pending source", async () => {
  const { FakeAgentRuntime } = await import("../../testing/fakes/agent-runtime.ts");
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReply(JSON.stringify({ ...verdict, verdict: "ambiguous", operation: "NOOP" }));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const secondRuntime = new FakeAgentRuntime();
  const gate = Promise.withResolvers<void>();
  for (const runtime of [deps.agentRuntime, secondRuntime])
    runtime
      .willReply(JSON.stringify({ candidates: [candidate] }))
      .willReplyAfter(gate.promise, JSON.stringify(verdict));
  const first = maintainRoomMemory(deps, actor, { throughSeq: seq });
  const second = maintainRoomMemory({ ...deps, agentRuntime: secondRuntime }, actor, { throughSeq: seq });
  await Promise.all([deps.agentRuntime.callStarted(4), secondRuntime.callStarted(2)]);
  gate.resolve();
  const results = await Promise.all([first, second]);
  expect(results.filter((result) => result.ok && result.value.admitted === 1)).toHaveLength(1);
  expect(results.filter((result) => result.ok && result.value.replayed)).toHaveLength(1);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toHaveLength(1);
});
