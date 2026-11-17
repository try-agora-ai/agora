import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { scenario } from "../../testing/memory-maintenance.ts";
import { postMessage } from "../rooms/index.ts";
import { checkpointVersions } from "./checkpoint.repo.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { publishRoomCheckpoint, readRoomCheckpoint } from "./room-checkpoint.ts";
import { setRoomMemory } from "./set-room-memory.ts";

// fails if: serialization of one message exceeds the call budget or its completed fragments are repeated on retry
it("splits an oversized serialized message and resumes inside it", async () => {
  const { deps, auth, roomId, actor, seq } = await scenario();
  await setRoomMemory(deps, auth, { roomId, enabled: false });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Original snapshot", sourceSeqs: [seq] }));
  expect((await publishRoomCheckpoint(deps, actor, seq)).ok).toBe(true);
  const text = `start${"\u0001".repeat(19_000)}end`;
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const runtime = new FakeAgentRuntime()
    .willReply(JSON.stringify({ summary: "Fragment saved", sourceSeqs: [posted.value.event.seq] }))
    .willReply("invalid JSON");
  expect(await publishRoomCheckpoint({ ...deps, agentRuntime: runtime }, actor, posted.value.event.seq)).toEqual({
    ok: false,
    error: { code: "model_unavailable" },
  });
  expect(runtime.calls).toHaveLength(2);
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.throughSeq).toBe(seq);
  const retry = new FakeAgentRuntime();
  for (let index = 0; index < 10; index++)
    retry.willReply(JSON.stringify({ summary: "All fragments", sourceSeqs: [posted.value.event.seq] }));
  expect((await publishRoomCheckpoint({ ...deps, agentRuntime: retry }, actor, posted.value.event.seq)).ok).toBe(true);
  expect(JSON.parse(retry.calls[0]?.messages[0] ?? "{}").previous).toBe("Fragment saved");
  const successful = [runtime.calls[0], ...retry.calls];
  expect(
    successful
      .flatMap((call) => JSON.parse(call?.messages[0] ?? "{}").messages)
      .filter((message) => message.seq === posted.value.event.seq)
      .map((message) => message.text)
      .join(""),
  ).toBe(text);
  for (const call of [...runtime.calls, ...retry.calls])
    expect(Math.ceil((call.systemPrompt.length + (call.messages[0]?.length ?? 0)) / 4)).toBeLessThanOrEqual(12_000);
});

// fails if: a retry repeats completed ranges, exposes a partial snapshot or expires a complete snapshot for a draft
it("resumes a failed summary without exposing partial progress or consuming complete snapshot retention", async () => {
  const { deps, auth, roomId, actor } = await scenario();
  await setRoomMemory(deps, auth, { roomId, enabled: false });
  let previousSeq = 0;
  for (let version = 1; version <= 4; version++) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: `Planning ${version}` });
    if (!posted.ok) throw new Error(posted.error.code);
    previousSeq = posted.value.event.seq;
    deps.agentRuntime.willReply(JSON.stringify({ summary: `Snapshot ${version}`, sourceSeqs: [] }));
    expect((await publishRoomCheckpoint(deps, actor, previousSeq)).ok).toBe(true);
  }
  const retained = await checkpointVersions(deps.db, auth, roomId);
  let throughSeq = previousSeq;
  for (let index = 0; index < 6; index++) {
    const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: "x".repeat(19_000) });
    if (!posted.ok) throw new Error(posted.error.code);
    throughSeq = posted.value.event.seq;
  }
  const failing = new FakeAgentRuntime()
    .willReply(JSON.stringify({ summary: "Partial continuity", sourceSeqs: [] }))
    .willReply("invalid JSON");
  expect(await publishRoomCheckpoint({ ...deps, agentRuntime: failing }, actor, throughSeq)).toEqual({
    ok: false,
    error: { code: "model_unavailable" },
  });
  const read = await readRoomCheckpoint(deps, auth, { roomId });
  expect(read.ok && read.value.snapshot?.throughSeq).toBe(previousSeq);
  expect(read.ok && read.value.snapshot?.summary).toBe("Snapshot 4");
  expect(await checkpointVersions(deps.db, auth, roomId)).toEqual(retained);
  const retry = new FakeAgentRuntime();
  for (let index = 0; index < 10; index++)
    retry.willReply(JSON.stringify({ summary: "Complete continuity", sourceSeqs: [] }));
  expect((await publishRoomCheckpoint({ ...deps, agentRuntime: retry }, actor, throughSeq)).ok).toBe(true);
  const resumed = JSON.parse(retry.calls[0]?.messages[0] ?? "{}");
  expect(resumed.previous).toBe("Partial continuity");
  const completedSeqs = JSON.parse(failing.calls[0]?.messages[0] ?? "{}").messages.map(
    (message: { seq: number }) => message.seq,
  );
  expect(
    retry.calls.flatMap((call) =>
      JSON.parse(call.messages[0] ?? "{}").messages.map((message: { seq: number }) => message.seq),
    ),
  ).not.toEqual(expect.arrayContaining(completedSeqs));
  const final = await readRoomCheckpoint(deps, auth, { roomId });
  expect(final.ok && final.value.snapshot?.throughSeq).toBe(throughSeq);
  expect((await checkpointVersions(deps.db, auth, roomId)).filter((version) => version.summary)).toHaveLength(4);
});

// fails if: a rebuild or backlog sends the whole Room in one model call instead of bounded ranges
it("rebuilds and extends a large Room with bounded calls and complete coverage", async () => {
  const { deps, auth, roomId, actor, seq } = await scenario();
  await setRoomMemory(deps, auth, { roomId, enabled: false });
  const covered: number[] = [seq];
  for (const phase of ["rebuild", "backlog"]) {
    for (let index = 0; index < 6; index++) {
      const posted = await postMessage(deps, auth, {
        roomId,
        eventId: randomUUID(),
        text: `${phase} ${index}: ${"x".repeat(19_000)}`,
      });
      if (!posted.ok) throw new Error(posted.error.code);
      covered.push(posted.value.event.seq);
    }
    for (let index = 0; index < 10; index++)
      deps.agentRuntime.willReply(JSON.stringify({ summary: "Bounded continuity.", sourceSeqs: [] }));
    const before = deps.agentRuntime.calls.length;
    const throughSeq = covered.at(-1);
    if (throughSeq === undefined) throw new Error("Missing coverage");
    expect(await publishRoomCheckpoint(deps, actor, throughSeq)).toEqual({
      ok: true,
      value: { processedThroughSeq: throughSeq },
    });
    const calls = deps.agentRuntime.calls.slice(before);
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls)
      expect(Math.ceil((call.systemPrompt.length + (call.messages[0]?.length ?? 0)) / 4)).toBeLessThanOrEqual(12_000);
    const read = await readRoomCheckpoint(deps, auth, { roomId });
    expect(read.ok && read.value.snapshot?.throughSeq).toBe(throughSeq);
    expect(read.ok && read.value.snapshot?.summary.length).toBeLessThanOrEqual(6000);
  }
  const inputs = deps.agentRuntime.calls.map((call) => JSON.parse(call.messages[0] ?? "{}"));
  expect(inputs.flatMap((input) => input.messages.map((message: { seq: number }) => message.seq))).toEqual(covered);
  expect(inputs[0].previous).toBeNull();
  expect(inputs.slice(1).every((input) => input.previous === "Bounded continuity.")).toBe(true);
});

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

// fails if: the summary's line hides why the model could not be called (#1072: staging read only model_unavailable)
it("names the runtime's reason when the summary's model cannot be called", async () => {
  const { deps, actor, seq } = await scenario();
  deps.agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willFailBeforeAnswer("oauth_auth");
  expect(await publishRoomCheckpoint(deps, actor, seq)).toEqual({ ok: false, error: { code: "model_unavailable" } });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room checkpoint", outcome: "retry", modelFailure: "oauth_auth" }),
  );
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
