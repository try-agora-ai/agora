import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario } from "../../testing/memory-maintenance.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createRoom, postMessage } from "../rooms/index.ts";
import { discoverRoomCheckpoints, inspectRoomCheckpoint } from "./checkpoint-work.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { publishRoomCheckpoint, readRoomCheckpoint } from "./room-checkpoint.ts";
import { setRoomMemory } from "./set-room-memory.ts";

// fails if: discovery depends on invoking an agent, or elapsed inactivity is not evaluated from the dependency clock
it("discovers human-only Rooms and flushes using controlled time", async () => {
  const { deps, actor, roomId, seq } = await scenario();
  expect((await discoverRoomCheckpoints(deps)).rooms).toContainEqual({ workspaceId: actor.workspaceId, roomId });
  expect(await inspectRoomCheckpoint(deps, actor)).toMatchObject({ throughSeq: seq, delayMs: 600_000 });
  const later = { ...deps, clock: { now: () => new Date("2026-11-10T12:10:00Z") } };
  expect(await inspectRoomCheckpoint(later, actor)).toMatchObject({ delayMs: 0 });
});

// fails if: a summary crosses Room/workspace boundaries or can be read by someone without Room access
it("isolates snapshots by Room, workspace and current permission", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Private launch continuity.", sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, seq);
  const other = await ownerOfNewWorkspace(deps, { subject: "linus", email: "linus@other.test", name: "Linus" });
  expect(await readRoomCheckpoint(deps, other.auth, { roomId })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  const outsider = await personIn(
    deps,
    auth.workspaceId,
    { subject: "bea", email: "bea@same.test", name: "Bea" },
    "member",
  );
  expect(await readRoomCheckpoint(deps, outsider.auth, { roomId })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  const room = await createRoom(deps, auth, { name: "Another conversation" });
  if (!room.ok) throw new Error(room.error.code);
  const read = await readRoomCheckpoint(deps, auth, { roomId: room.value.id });
  expect(read.ok && read.value.snapshot).toBeNull();
});

// fails if: switching memory off also stops continuity, or old durable items leak back into B
it("maintains continuity while durable Room memory is off", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  await setRoomMemory(deps, auth, { roomId, enabled: false });
  expect(await maintainRoomMemory(deps, actor, { throughSeq: seq })).toEqual({
    ok: false,
    error: { code: "memory_off" },
  });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Goal: beta planning.", sourceSeqs: [seq] }));
  expect((await publishRoomCheckpoint(deps, actor, seq)).ok).toBe(true);
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.summary).toBe("Goal: beta planning.");
  expect(read.ok && read.value.snapshot?.text).toContain("Memory is off.");
  expect(deps.agentRuntime.calls).toHaveLength(1);
});

// fails if: an over-budget or invented-source summary advances coverage
it.each([
  { summary: "x".repeat(6001), sourceSeqs: [] },
  { summary: "Unsupported continuity.", sourceSeqs: [99999] },
])("refuses invalid continuity %# without publishing coverage", async (output) => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify(output));
  expect(await publishRoomCheckpoint(deps, actor, seq)).toEqual({ ok: false, error: { code: "model_unavailable" } });
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot).toBeNull();
});

// fails if: retries republish the same snapshot or the tenth increment feeds its own summary back as primary evidence
it("replays publication and reconstructs the tenth increment from original messages", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  let throughSeq = seq;
  for (let version = 1; version <= 10; version++) {
    if (version > 1) {
      const posted = await postMessage(deps, auth, {
        roomId,
        eventId: randomUUID(),
        text: `New planning thread ${version}`,
      });
      if (!posted.ok) throw new Error(posted.error.code);
      throughSeq = posted.value.event.seq;
    }
    deps.agentRuntime.willReply('{"candidates":[]}');
    await maintainRoomMemory(deps, actor, { throughSeq });
    deps.agentRuntime.willReply(JSON.stringify({ summary: `Continuity ${version}.`, sourceSeqs: [throughSeq] }));
    await publishRoomCheckpoint(deps, actor, throughSeq);
    await publishRoomCheckpoint(deps, actor, throughSeq);
  }
  expect(deps.agentRuntime.calls).toHaveLength(20);
  const ninth = JSON.parse(deps.agentRuntime.calls[17]?.messages[0] ?? "{}");
  expect(ninth.previous).toBe("Continuity 8.");
  const tenth = JSON.parse(deps.agentRuntime.calls[19]?.messages[0] ?? "{}");
  expect(tenth.previous).toBeNull();
  expect(tenth.messages).toHaveLength(10);
  expect(tenth.messages[0].seq).toBe(seq);
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.summary).toBe("Continuity 10.");
});

// fails if: retention deletes versions or keeps content older than the current and three previous snapshots
it("keeps five version records but only four contents", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  let throughSeq = seq;
  for (let version = 1; version <= 5; version++) {
    if (version > 1) {
      const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: `Planning ${version}` });
      if (!posted.ok) throw new Error(posted.error.code);
      throughSeq = posted.value.event.seq;
    }
    deps.agentRuntime.willReply('{"candidates":[]}');
    await maintainRoomMemory(deps, actor, { throughSeq });
    deps.agentRuntime.willReply(JSON.stringify({ summary: `Continuity ${version}.`, sourceSeqs: [throughSeq] }));
    await publishRoomCheckpoint(deps, actor, throughSeq);
  }
  const { checkpointVersions } = await import("./checkpoint.repo.ts");
  expect(await checkpointVersions(deps.db, auth, roomId)).toEqual([
    { increment: 5, summary: "Continuity 5.", record: "" },
    { increment: 4, summary: "Continuity 4.", record: "" },
    { increment: 3, summary: "Continuity 3.", record: "" },
    { increment: 2, summary: "Continuity 2.", record: "" },
    { increment: 1, summary: "", record: "" },
  ]);
});

// fails if: two concurrent generators can publish competing versions with the same coverage
it("publishes only one concurrent snapshot and retries the stale generator", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const gate = Promise.withResolvers<void>();
  const output = JSON.stringify({ summary: "Goal: beta planning.", sourceSeqs: [seq] });
  deps.agentRuntime.willReplyAfter(gate.promise, output).willReplyAfter(gate.promise, output);
  const pending = Promise.all([publishRoomCheckpoint(deps, actor, seq), publishRoomCheckpoint(deps, actor, seq)]);
  await deps.agentRuntime.callStarted(3);
  gate.resolve();
  const results = await pending;
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: { code: "stale_batch" } }]);
  const { checkpointVersions } = await import("./checkpoint.repo.ts");
  expect(await checkpointVersions(deps.db, auth, roomId)).toHaveLength(1);
});

// fails if: the combined record and maximum-size continuity overflow band B
it("keeps a full continuity and a saturated record within the snapshot budget", async () => {
  const { deps, auth, actor, roomId, seq } = await scenario();
  const { markMemory } = await import("./mark-memory.ts");
  for (let item = 1; item <= 30; item++) {
    const marked = await markMemory(deps, auth, {
      roomId,
      eventId: randomUUID(),
      kind: "fact",
      statement: `Launch planning reference ${item}: ${"x".repeat(200)}`,
      sourceSeq: seq,
      keepSimilar: true,
    });
    expect(marked.ok).toBe(true);
  }
  const work = await inspectRoomCheckpoint(deps, actor);
  if (!work) throw new Error("Missing checkpoint work");
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: work.throughSeq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "s".repeat(6000), sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, work.throughSeq);
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.summary.length).toBe(6000);
  expect(read.ok && Math.ceil((read.value.snapshot?.text.length ?? Infinity) / 4)).toBeLessThanOrEqual(3500);
});
