import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario } from "../../testing/memory-maintenance.ts";
import { postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: the budget is applied per candidate instead of across the whole committed Room batch
it("admits at most three new items per batch and preserves the rest as explicit refusals", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const facts = [
    "The initial rollout targets enterprise customers",
    "Support answers every weekday before noon",
    "Release approval belongs to the security team",
    "The incident exercise runs every Thursday",
  ];
  const candidates = [];
  let throughSeq = seq;
  for (const text of facts) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    throughSeq = posted.value.event.seq;
    candidates.push({
      ...candidate,
      kind: "fact",
      statement: text,
      evidence: [{ seq: throughSeq, start: 0, end: text.length, quote: text }],
    });
  }
  deps.agentRuntime.willReply(JSON.stringify({ candidates }));
  for (const _ of candidates) deps.agentRuntime.willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(result.ok && result.value.admitted).toBe(3);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toHaveLength(3);
  expect(JSON.stringify(deps.logger.lines)).toContain("batch_full");
});

// fails if: a quiet Room is never inspected daily, replay repeats the hygiene, or inspection refreshes validity
it("runs daily hygiene on quiet Rooms without renewing validity or consulting the model", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.clock = { now: () => new Date("2026-11-11T12:00:00Z") };
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const hygiene = deps.logger.lines.filter((line) => line.msg === "memory hygiene");
  expect(hygiene).toHaveLength(2);
  expect(hygiene).toMatchObject([
    { activeItems: 1, expiredItems: 0, futureItems: 0 },
    { activeItems: 1, expiredItems: 0, futureItems: 0 },
  ]);
  expect(JSON.stringify(hygiene)).not.toContain(roomId);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items[0]?.validFrom).toEqual(new Date("2026-11-10T12:00:00Z"));
});

// fails if: expired/future heads disappear from dedupe/cap or hygiene deletes valid items to make room
it("counts expired and future heads toward the Room cap without expiring or deleting them", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const { admitRoomMemory } = await import("./admit-room-memory.ts");
  const processor = { model: "fixture", version: "1", configuration: "fixture-v1" };
  for (let index = 0; index < 150; index++) {
    const result = await admitRoomMemory(deps, actor, {
      roomId,
      eventId: randomUUID(),
      kind: "fact",
      statement: `Operational constraint ${index} applies to this delivery`,
      evidence: candidate.evidence,
      processedFromSeq: 1,
      processedThroughSeq: seq,
      extractor: processor,
      verifier: processor,
      verdict: "supported",
      validatedAt: deps.clock.now(),
      validFrom: new Date(index === 1 ? "2026-11-12T12:00:00Z" : "2026-11-01T12:00:00Z"),
      ...(index === 0 ? { validTo: new Date("2026-11-09T12:00:00Z") } : {}),
    });
    expect(result.ok).toBe(true);
  }
  const text = "The beta release needs a security signoff";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            kind: "fact",
            statement: text,
            evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
          },
        ],
      }),
    )
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(0);
  expect(JSON.stringify(deps.logger.lines)).toContain("memory_full");
  const hygiene = deps.logger.lines.filter((line) => line.msg === "memory hygiene");
  expect(hygiene).toMatchObject([{ activeItems: 150, expiredItems: 1, futureItems: 1, saturated: true }]);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toHaveLength(148);
});

// fails if: the maintainer spends model calls relearning its own metadata-only events from overlap
it("advances over its own memory events without extracting the old conversation again", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const { listRoomEvents } = await import("../rooms/index.ts");
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!events.ok || !events.value.events.at(-1)) throw new Error("Missing admitted event");
  const throughSeq = events.value.events.at(-1)?.seq;
  if (throughSeq === undefined) throw new Error("Missing event sequence");
  const result = await maintainRoomMemory(deps, actor, { throughSeq });
  expect(result.ok && result.value.processedThroughSeq).toBe(throughSeq);
  expect(deps.agentRuntime.calls).toHaveLength(2);
});
