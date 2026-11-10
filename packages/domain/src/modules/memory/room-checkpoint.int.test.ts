import { expect, it } from "vitest";
import { scenario } from "../../testing/memory-maintenance.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { publishRoomCheckpoint, readRoomCheckpoint } from "./room-checkpoint.ts";

// fails if: admission and continuity never publish a shared coverage for subsequent Runs
it("publishes a continuity snapshot only after the maintainer covered its sources", async () => {
  const { deps, auth, roomId, actor, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(
    JSON.stringify({
      summary: `Goal: launch beta (message #${seq}). State: planning. Open threads: date.`,
      sourceSeqs: [seq],
    }),
  );
  await publishRoomCheckpoint(deps, actor, seq);
  const result = await readRoomCheckpoint(deps, auth, { roomId });
  expect(result.ok && result.value.snapshot?.throughSeq).toBe(seq);
  expect(result.ok && result.value.snapshot?.summary).toContain("Goal: launch beta");
});

// fails if: a contested item's summary remains readable or keeps retained copies of excluded content
it("invalidates continuity before a contested source can be read", async () => {
  const { deps, auth, roomId, actor, seq, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Goal: beta. Open: launch review.", sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, seq);
  const { listRoomMemory } = await import("./read-memory.ts");
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing memory");
  const { contestMemory } = await import("./change-memory.ts");
  const { randomUUID } = await import("node:crypto");
  await contestMemory(deps, auth, { roomId, memoryId: panel.value.items[0].id, eventId: randomUUID() });
  const { latestCheckpoint } = await import("./checkpoint.repo.ts");
  expect((await latestCheckpoint(deps.db, auth, roomId))?.summary).toBe("");
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot).toBeNull();
});

// fails if: summary failure hides the previous coverage or silently claims that the new message is covered
it("preserves the published snapshot and reports a gap after summary generation fails", async () => {
  const { deps, auth, roomId, actor, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Goal: beta planning.", sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, seq);
  const { postMessage } = await import("../rooms/index.ts");
  const { randomUUID } = await import("node:crypto");
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: "The next planning thread is open",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: posted.value.event.seq });
  deps.agentRuntime.willReply("invalid JSON");
  expect(await publishRoomCheckpoint(deps, actor, posted.value.event.seq)).toEqual({
    ok: false,
    error: { code: "model_unavailable" },
  });
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.throughSeq).toBe(seq);
  expect(read.ok && read.value.gap).toBe(true);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("beta planning");
});

// fails if: automatically admitted snapshot items lack a stable version ref and the original message's date
it("labels automatic memory with version refs, source seqs and dates without inventing a confirmer", async () => {
  const { deps, auth, roomId, actor, seq, candidate, verdict } = await scenario();
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Goal: launch beta.", sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, seq);
  const result = await readRoomCheckpoint(deps, auth, { roomId });
  const text = result.ok ? result.value.snapshot?.text : "";
  expect(text).toContain('ref="memory_');
  expect(text).toContain(`seq="${seq}" at="2026-11-10T12:00:00.000Z"`);
  expect(text).toContain('version="memory_');
  expect(text).not.toContain("confirmed by");
});
