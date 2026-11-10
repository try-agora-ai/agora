import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { scenario } from "../../testing/memory-maintenance.ts";
import { listRoomEvents, postMessage } from "../rooms/index.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

// fails if: two independently generated batches both commit, or replay duplicates versions/events after a contest
it("serializes concurrent commits and absorbs a repeated range without calling the model", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const gate = Promise.withResolvers<void>();
  const second = new FakeAgentRuntime();
  for (const runtime of [deps.agentRuntime, second])
    runtime
      .willReply(JSON.stringify({ candidates: [candidate] }))
      .willReplyAfter(gate.promise, JSON.stringify(verdict));
  const firstRun = maintainRoomMemory(deps, actor, { throughSeq: seq });
  const secondRun = maintainRoomMemory({ ...deps, agentRuntime: second }, actor, { throughSeq: seq });
  await Promise.all([deps.agentRuntime.callStarted(2), second.callStarted(2)]);
  gate.resolve();
  const outcomes = await Promise.all([firstRun, secondRun]);
  expect(outcomes.filter((result) => result.ok && result.value.admitted === 1)).toHaveLength(1);
  expect(outcomes.filter((result) => result.ok && result.value.replayed)).toHaveLength(1);
  // fails if: the losing concurrent attempt claims it covered the committed range again
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "memory maintenance")
      .map((line) => line.coveredEvents)
      .sort(),
  ).toEqual([0, 1]);
  const replay = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(replay.ok && replay.value.replayed).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  const memory = await listRoomMemory(deps, auth, { roomId });
  expect(memory.ok && memory.value.items).toHaveLength(1);
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(events.ok && events.value.events.filter((event) => event.type === "memory.admitted")).toHaveLength(1);
});

// fails if: a verifier failure advances coverage or a retry has to skip over a partially committed candidate
it("leaves the whole range retryable when verification fails after an earlier candidate was verified", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(
      JSON.stringify({
        candidates: [candidate, { ...candidate, statement: "A second important statement for the Room" }],
      }),
    )
    .willReply(JSON.stringify(verdict))
    .willFail(503, true);
  const failed = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(failed.ok || failed.error.code).toBe("model_unavailable");
  const empty = await listRoomMemory(deps, auth, { roomId });
  expect(empty.ok && empty.value.items).toEqual([]);
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  const retry = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(retry.ok && retry.value.admitted).toBe(1);
  expect(retry.ok && retry.value.processedThroughSeq).toBe(seq);
});

// fails if: disabling maintenance while the verifier runs still allows its result to commit or consumes the range
it.each(["room", "workspace", "archived"])("rechecks %s state between verification and commit", async (scope) => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const gate = Promise.withResolvers<void>();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReplyAfter(gate.promise, JSON.stringify(verdict));
  const pending = maintainRoomMemory(deps, actor, { throughSeq: seq });
  await deps.agentRuntime.callStarted(2);
  const { setRoomMemory, setWorkspaceRoomMemory } = await import("./set-room-memory.ts");
  if (scope === "archived") {
    const { archiveRoom } = await import("../rooms/index.ts");
    await archiveRoom(deps, auth, { roomId, eventId: randomUUID() });
  } else await (scope === "room" ? setRoomMemory : setWorkspaceRoomMemory)(deps, auth, { roomId, enabled: false });
  gate.resolve();
  const result = await pending;
  expect(result.ok || result.error.code).toBe(scope === "archived" ? "room_archived" : "memory_off");
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toEqual([]);
});

// fails if: normal conversation after the requested cutoff repeatedly invalidates an otherwise unchanged batch
it("commits an unchanged historical range while new messages continue arriving", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  const gate = Promise.withResolvers<void>();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReplyAfter(gate.promise, JSON.stringify(verdict));
  const pending = maintainRoomMemory(deps, actor, { throughSeq: seq });
  await deps.agentRuntime.callStarted(2);
  await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: "Here is a separate discussion for tomorrow" });
  gate.resolve();
  const result = await pending;
  expect(result.ok && result.value.admitted).toBe(1);
  expect(result.ok && result.value.processedThroughSeq).toBe(seq);
});

// fails if: a failed cursor write leaves already-admitted items/events behind and prevents a clean retry
it("rolls back the entire batch when cursor persistence fails after admission", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await deps.db.$client.query(
    "create function fail_maintenance_cursor() returns trigger language plpgsql as $$ begin raise exception 'forced maintenance cursor failure'; end $$",
  );
  await deps.db.$client.query(
    "create trigger fail_maintenance_cursor before insert on room_memory_maintenance for each row execute function fail_maintenance_cursor()",
  );
  try {
    await expect(maintainRoomMemory(deps, actor, { throughSeq: seq })).rejects.toThrow();
    const empty = await listRoomMemory(deps, auth, { roomId });
    expect(empty.ok && empty.value.items).toEqual([]);
    const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
    expect(events.ok && events.value.events.filter((event) => event.type.startsWith("memory."))).toEqual([]);
  } finally {
    await deps.db.$client.query("drop trigger fail_maintenance_cursor on room_memory_maintenance");
    await deps.db.$client.query("drop function fail_maintenance_cursor()");
  }
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  const retry = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(retry.ok && retry.value.admitted).toBe(1);
});

// fails if: a contest arriving during verification is overwritten by a stale result
it("refuses stale generation after a memory exception without advancing the range", async () => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const initial = await listRoomMemory(deps, auth, { roomId });
  if (!initial.ok || !initial.value.items[0]) throw new Error("Missing item");
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: "The team is evaluating another date for launch",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const gate = Promise.withResolvers<void>();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReplyAfter(gate.promise, JSON.stringify(verdict));
  const pending = maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  await deps.agentRuntime.callStarted(4);
  const { contestMemory } = await import("./change-memory.ts");
  await contestMemory(deps, auth, { roomId, memoryId: initial.value.items[0].id, eventId: randomUUID() });
  gate.resolve();
  const stale = await pending;
  expect(stale.ok || stale.error.code).toBe("stale_batch");
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [] }));
  const retried = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(retried.ok && retried.value.replayed).toBe(false);
});

// fails if: replay/backfill can reactivate a forgotten or erased item, including with a paraphrase
it.each(["forget", "erase"])("does not reactivate memory after %s", async (action) => {
  const { deps, auth, roomId, seq, actor, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const { forgetMemory, eraseMemory } = await import("./change-memory.ts");
  await (action === "forget" ? forgetMemory : eraseMemory)(deps, auth, {
    roomId,
    memoryId: panel.value.items[0].id,
    eventId: randomUUID(),
  });
  const replay = await maintainRoomMemory(deps, actor, { throughSeq: seq });
  expect(replay.ok && replay.value.replayed).toBe(true);
  expect(deps.agentRuntime.calls).toHaveLength(2);
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: "Please check the remaining questions for next week",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [{ ...candidate, statement: "The launch date is set for 15 January" }] }))
    .willReply(JSON.stringify(verdict));
  const retry = await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  expect(retry.ok && retry.value.admitted).toBe(0);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
});
