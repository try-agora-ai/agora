import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { listRoomEvents, postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: the maintainer never turns a delta into verified memory or shares extractor confidence with its verifier
it("extracts, independently verifies and admits a Room batch with evidence", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toMatchObject([
    {
      statement: TEXT,
      confirmedBy: null,
      validFrom: new Date("2026-11-10T12:00:00Z"),
      admission: { verdict: "supported", evidence: [{ seq, quote: TEXT }] },
    },
  ]);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  expect(deps.agentRuntime.calls[1]?.messages.join(" ")).not.toContain("confidence");
  expect(deps.agentRuntime.calls[1]?.messages.join(" ")).toContain(TEXT);
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    JSON.stringify(events.ok && events.value.events.filter((event) => event.type.startsWith("memory."))),
  ).not.toContain(TEXT);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
});

// fails if: verified explicit corrections are ignored or mutate a previous version instead of appending a new one
it("supersedes the latest head with an explicit correction and keeps bitemporal history", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const previous = panel.value.items[0];
  const text = "Correction: we have agreed to launch on 22 January instead";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const correction = {
    ...candidate,
    statement: text,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
  };
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [correction] }))
    .willReply(
      JSON.stringify({ ...verdict, operation: "SUPERSEDE", targetId: previous.id, validFrom: "2026-11-03T12:00:00Z" }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const { readMemoryHistory } = await import("./read-memory.ts");
  const history = await readMemoryHistory(deps, auth, { roomId, memoryId: previous.id });
  expect(history.ok && history.value.map((item) => [item.statement, item.status, item.validTo])).toEqual([
    [text, "active", null],
    [TEXT, "superseded", new Date("2026-11-10T12:00:00Z")],
  ]);
});

// fails if: reinforcement is ignored, duplicates a live item, or renews validity just because someone repeated it
it("reinforces with a new primary source without renewing the original validity", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const before = await listRoomMemory(deps, auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw new Error("Missing item");
  const original = before.value.items[0];
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: TEXT });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [{ ...candidate, evidence: [{ ...candidate.evidence[0], seq: posted.value.event.seq }] }],
      }),
    )
    .willReply(
      JSON.stringify({ ...verdict, operation: "REINFORCE", targetId: original.id, validFrom: "2026-11-09T12:00:00Z" }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const after = await listRoomMemory(deps, auth, { roomId });
  expect(after.ok && after.value.items).toMatchObject([
    { statement: TEXT, validFrom: original.validFrom, sourceSeqs: [posted.value.event.seq], supersedesId: original.id },
  ]);
  expect(after.ok && after.value.items).toHaveLength(1);
});

// fails if: resolution picks a winner by recency or leaves one side of an explicitly resolved conflict active
it("keeps disagreement explicit until a new human resolution closes both sides", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const initial = await listRoomMemory(deps, auth, { roomId });
  if (!initial.ok || !initial.value.items[0]) throw new Error("Missing item");
  const first = initial.value.items[0];
  const alternate = "We have agreed to launch the beta on 22 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: alternate });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            statement: alternate,
            evidence: [{ seq: posted.value.event.seq, start: 0, end: alternate.length, quote: alternate }],
          },
        ],
      }),
    )
    .willReply(JSON.stringify({ ...verdict, conflictWithId: first.id }));
  await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  const disputed = await listRoomMemory(deps, auth, { roomId });
  expect(disputed.ok && disputed.value.items.map((item) => item.status)).toEqual(["conflicted", "conflicted"]);
  const resolution = "Resolved by the team: launch on 29 January";
  const decided = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: resolution });
  if (!decided.ok) throw new Error(decided.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            statement: resolution,
            evidence: [{ seq: decided.value.event.seq, start: 0, end: resolution.length, quote: resolution }],
          },
        ],
      }),
    )
    .willReply(
      JSON.stringify({ ...verdict, operation: "RESOLVE", targetId: first.id, validFrom: "2026-11-05T12:00:00Z" }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: decided.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const resolved = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(resolved.ok && resolved.value.items.map((item) => [item.statement, item.status])).toEqual([
    [resolution, "active"],
  ]);
});

// fails if: a contest is never reprocessed, or rephrasing the contested evidence reactivates the same assertion
it("reprocesses contested primary sources without relearning a paraphrase from the same evidence", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const { contestMemory } = await import("./change-memory.ts");
  const contested = await contestMemory(deps, auth, {
    roomId,
    memoryId: panel.value.items[0].id,
    eventId: randomUUID(),
  });
  if (!contested.ok) throw new Error(contested.error.code);
  const replay = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(replay.ok && replay.value.replayed).toBe(true);
  deps.agentRuntime
    .willReply(
      JSON.stringify({ candidates: [{ ...candidate, statement: "The beta launch has been set for 15 January" }] }),
    )
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: contested.value.event.seq });
  expect(deps.agentRuntime.calls).toHaveLength(4);
  expect(deps.agentRuntime.calls[2]?.messages.join(" ")).toContain(TEXT);
  expect(result.ok && result.value.admitted).toBe(0);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
  expect(JSON.stringify(deps.logger.lines)).toContain("excluded_evidence");
});

// fails if: lexical similarity is ignored or is used to merge/replace an item without a verified operation
it("refuses a similar ADD instead of silently merging or duplicating an existing assertion", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const text = "On 15 January we have agreed to launch the beta";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            statement: text,
            evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
          },
        ],
      }),
    )
    .willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(0);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.statement)).toEqual([TEXT]);
  expect(JSON.stringify(deps.logger.lines)).toContain("similar_candidate");
});

// fails if: the maintainer drops a verified commitment's responsible person or deadline
it("preserves the human assignee and deadline of a verified commitment", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [{ ...candidate, kind: "commitment" }] }))
    .willReply(JSON.stringify({ ...verdict, assigneeUserId: auth.userId, dueAt: "2026-12-01T12:00:00Z" }));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toMatchObject([
    { kind: "commitment", assigneeUserId: auth.userId, dueAt: new Date("2026-12-01T12:00:00Z") },
  ]);
});

// fails if: the extractor receives the panel's effective predecessor instead of the actual current chain head
it("corrects the newest recorded head even when the panel still projects an earlier valid version", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const initial = await listRoomMemory(deps, auth, { roomId });
  if (!initial.ok || !initial.value.items[0]) throw new Error("Missing item");
  const originalId = initial.value.items[0].id;
  const { readMemoryHistory } = await import("./read-memory.ts");
  let targetId = originalId;
  for (const [text, validFrom] of [
    ["The team explicitly changes the launch to 20 January, valid from 2026-11-20", "2026-11-20T12:00:00Z"],
    ["Correction: the team changes the launch to 21 January, valid from 2026-11-21", "2026-11-21T12:00:00Z"],
  ]) {
    if (!text || !validFrom) throw new Error("Missing correction fixture");
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    deps.agentRuntime
      .willReply(
        JSON.stringify({
          candidates: [
            {
              ...candidate,
              statement: text,
              evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
            },
          ],
        }),
      )
      .willReply(JSON.stringify({ ...verdict, operation: "SUPERSEDE", targetId, validFrom }));
    const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
    expect(result.ok && result.value.admitted).toBe(1);
    const existing = JSON.parse(deps.agentRuntime.calls.at(-2)?.messages[0] ?? "{}").existing;
    expect(existing).toMatchObject([{ id: targetId }]);
    const history = await readMemoryHistory(deps, auth, { roomId, memoryId: originalId });
    if (!history.ok || !history.value[0]) throw new Error("Missing chain head");
    targetId = history.value[0].id;
  }
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.id)).toEqual([originalId]);
  const history = await readMemoryHistory(deps, auth, { roomId, memoryId: originalId });
  expect(history.ok && history.value.map((item) => item.status)).toEqual(["active", "superseded", "superseded"]);
});

// fails if: a contested version can never be corrected even after a new explicit primary source arrives
it("replaces a suspended item only after new verified primary evidence arrives", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const { contestMemory } = await import("./change-memory.ts");
  await contestMemory(deps, auth, { roomId, memoryId: panel.value.items[0].id, eventId: randomUUID() });
  const text = "Correction: the agreed launch date is now 22 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            statement: text,
            evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
          },
        ],
      }),
    )
    .willReply(
      JSON.stringify({
        ...verdict,
        operation: "SUPERSEDE",
        targetId: panel.value.items[0].id,
        validFrom: "2026-11-05T12:00:00Z",
      }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items.map((item) => item.statement)).toEqual([text]);
});

// fails if: a third conflicting claim overwrites an existing dispute link and strands one of its unresolved sides
it("preserves an unresolved dispute when a third conflicting assertion arrives", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const initial = await listRoomMemory(deps, auth, { roomId });
  if (!initial.ok || !initial.value.items[0]) throw new Error("Missing item");
  const firstId = initial.value.items[0].id;
  const outcomes = [];
  for (const text of ["The agreed launch is on 22 January", "The agreed launch is on 29 January"]) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    deps.agentRuntime
      .willReply(
        JSON.stringify({
          candidates: [
            {
              ...candidate,
              statement: text,
              evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
            },
          ],
        }),
      )
      .willReply(JSON.stringify({ ...verdict, conflictWithId: firstId }));
    const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
    outcomes.push(result.ok && result.value.admitted);
  }
  expect(outcomes).toEqual([1, 0]);
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok) throw new Error(panel.error.code);
  expect(panel.value.items).toHaveLength(2);
  const first = panel.value.items.find((item) => item.id === firstId);
  const second = panel.value.items.find((item) => item.id !== firstId);
  expect(first?.conflictWithId).toBe(second?.id);
  expect(second?.conflictWithId).toBe(firstId);
});

// fails if: a human agreement split across two batches loses its earlier literal context or cannot cite it
it("verifies a new human agreement against a small overlap of previous primary messages", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [] }));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const text = "Yes, that is the plan we have agreed";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const agreement = {
    ...candidate,
    evidence: [...candidate.evidence, { seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
  };
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [agreement] })).willReply(JSON.stringify(verdict));
  const result = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const verification = JSON.parse(deps.agentRuntime.calls.at(-1)?.messages[0] ?? "{}");
  expect(verification.sources.map((source: { seq: number }) => source.seq)).toEqual([seq, posted.value.event.seq]);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items[0]?.sourceSeqs).toEqual([seq, posted.value.event.seq]);
});

// fails if: the human-consensus gate for decisions also blocks independently verified operational fact corrections
it("allows a verified operational fact correction without inventing human consensus", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [{ ...candidate, kind: "fact" }] }))
    .willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const { appendEvent } = await import("../rooms/index.ts");
  const { ok } = await import("../../platform/result.ts");
  const text = "The deployment service now reports release window 22 January";
  const source = await appendEvent(
    deps,
    auth,
    {
      roomId,
      eventId: randomUUID(),
      type: "message.posted",
      author: { type: "agent", id: randomUUID() },
      payload: { text },
    },
    { authorize: async () => ok(undefined) },
  );
  if (!source.ok) throw new Error(source.error.code);
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [
          {
            ...candidate,
            kind: "fact",
            statement: text,
            evidence: [{ seq: source.value.event.seq, start: 0, end: text.length, quote: text }],
          },
        ],
      }),
    )
    .willReply(
      JSON.stringify({
        ...verdict,
        operation: "SUPERSEDE",
        targetId: panel.value.items[0].id,
        explicitHumanAssertion: false,
        validFrom: "2026-11-03T12:00:00Z",
      }),
    );
  const result = await maintainRoomMemory(deps, actor, { throughSeq: source.value.event.seq });
  expect(result.ok && result.value.admitted).toBe(1);
  const updated = await listRoomMemory(deps, auth, { roomId });
  expect(updated.ok && updated.value.items).toMatchObject([{ kind: "fact", statement: text, confirmedBy: null }]);
});
