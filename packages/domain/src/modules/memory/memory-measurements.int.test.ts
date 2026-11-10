import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { publishRoomCheckpoint } from "./room-checkpoint.ts";

// fails if: attempted usage is only totaled at success, stages/configuration are lost, or replay charges twice
it("reports each model attempt by stage and reports committed coverage without conversation content", async () => {
  const { deps, actor, seq, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }), {
      inputTokens: 120,
      outputTokens: 20,
      costUsd: 0.002,
      cacheUsageKnown: true,
    })
    .willReply(JSON.stringify(verdict), { inputTokens: 70, outputTokens: 10, costUsd: 0.001 });
  expect((await maintainRoomMemory(deps, actor, { throughSeq: seq })).ok).toBe(true);
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Summary canary must stay private", sourceSeqs: [seq] }), {
    inputTokens: 30,
    outputTokens: 5,
    costUsd: 0.0005,
  });
  expect((await publishRoomCheckpoint(deps, actor, seq)).ok).toBe(true);
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const usage = deps.logger.lines.filter((line) => line.msg === "memory model usage");
  expect(
    usage.map(({ stage, inputTokens, outputTokens, costUsd }) => ({ stage, inputTokens, outputTokens, costUsd })),
  ).toEqual([
    { stage: "extractor", inputTokens: 120, outputTokens: 20, costUsd: 0.002 },
    { stage: "verifier", inputTokens: 70, outputTokens: 10, costUsd: 0.001 },
    { stage: "summary", inputTokens: 30, outputTokens: 5, costUsd: 0.0005 },
  ]);
  expect(usage[0]).toMatchObject({
    model: "gpt-6-luna",
    prompt: "2",
    policy: "adr-0116",
    configuration: "room-maintenance-v1",
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  expect(deps.logger.lines.find((line) => line.msg === "memory maintenance")).toMatchObject({
    coveredEvents: 1,
    pendingEvents: 0,
    lagMs: 0,
  });
  expect(deps.logger.lines.find((line) => line.msg === "memory quality")).toMatchObject({
    source: "verification",
    verdict: "supported",
  });
  expect(JSON.stringify(deps.logger.lines)).not.toContain(TEXT);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Summary canary must stay private");
});

// fails if: failed extraction hides spent tokens/backlog, or a different workspace can measure a hidden Room
it("measures failed attempts and overdue coverage without reading another workspace", async () => {
  const first = await scenario();
  const second = await ownerOfNewWorkspace(first.deps, { subject: "other", email: "other@other.test", name: "Other" });
  const { deps, actor, seq } = first;
  deps.clock = { now: () => new Date("2026-11-12T12:00:00Z") };
  deps.agentRuntime.willReply("invalid JSON with private source text", { inputTokens: 42, costUsd: 0.003 });
  expect(await maintainRoomMemory(deps, actor, { throughSeq: seq })).toEqual({
    ok: false,
    error: { code: "model_unavailable" },
  });
  expect(deps.logger.lines.find((line) => line.msg === "memory model usage")).toMatchObject({
    stage: "extractor",
    inputTokens: 42,
    costUsd: 0.003,
  });
  expect(deps.logger.lines.find((line) => line.msg === "memory maintenance")).toMatchObject({
    outcome: "retry",
    coveredEvents: 0,
    pendingEvents: 1,
    lagMs: 172_800_000,
  });
  const before = deps.logger.lines.length;
  expect(
    await maintainRoomMemory(deps, { ...actor, workspaceId: second.auth.workspaceId }, { throughSeq: seq }),
  ).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(deps.logger.lines).toHaveLength(before);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("private source text");
});

// fails if: revoked continuity is served or its observation is indistinguishable from a cache that never existed
it("reports an invalidated checkpoint only after the caller passes Room access", async () => {
  const { deps, actor, seq, auth, roomId, candidate, verdict } = await scenario();
  const { contestMemory } = await import("./change-memory.ts");
  const { listRoomMemory } = await import("./read-memory.ts");
  const { readRoomCheckpoint } = await import("./room-checkpoint.ts");
  const { randomUUID } = await import("node:crypto");
  deps.agentRuntime.willReply(JSON.stringify({ candidates: [candidate] })).willReply(JSON.stringify(verdict));
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  deps.agentRuntime.willReply(JSON.stringify({ summary: "Private continuity canary", sourceSeqs: [seq] }));
  await publishRoomCheckpoint(deps, actor, seq);
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  await contestMemory(deps, auth, { roomId, memoryId: panel.value.items[0].id, eventId: randomUUID() });
  const other = await ownerOfNewWorkspace(deps, { subject: "other", email: "other@other.test", name: "Other" });
  await readRoomCheckpoint(deps, other.auth, { roomId });
  expect(deps.logger.lines.filter((line) => line.msg === "memory invalidation")).toEqual([]);
  const result = await readRoomCheckpoint(deps, auth, { roomId });
  expect(result.ok && result.value.snapshot).toBeNull();
  expect(deps.logger.lines.filter((line) => line.msg === "memory invalidation")).toMatchObject([
    { outcome: "observed", layer: "checkpoint", count: 1 },
  ]);
});

// fails if: the runtime's normalized cache zeros are presented as a provider measurement
it("keeps absent provider cache reporting unknown while retaining positive reported cache tokens", async () => {
  const { deps, actor, seq, candidate, verdict } = await scenario();
  deps.agentRuntime
    .willReply(JSON.stringify({ candidates: [candidate] }))
    .willReply(JSON.stringify(verdict), { cacheReadTokens: 50 });
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const usage = deps.logger.lines.filter((line) => line.msg === "memory model usage");
  expect(usage[0]?.cacheReadTokens).toBeUndefined();
  expect(usage[0]?.cacheWriteTokens).toBeUndefined();
  expect(usage[1]?.cacheReadTokens).toBe(50);
  expect(usage[1]?.cacheWriteTokens).toBeUndefined();
});

// fails if: a provider failure without usage is silently billed as free or disappears from attempted calls
it("reports unknown usage when a provider fails before reporting tokens", async () => {
  const { deps, actor, seq } = await scenario();
  deps.agentRuntime.willFail(401, false);
  await maintainRoomMemory(deps, actor, { throughSeq: seq });
  const usage = deps.logger.lines.filter((line) => line.msg === "memory model usage");
  expect(usage).toMatchObject([{ stage: "extractor" }]);
  expect(usage[0]?.costUsd).toBeUndefined();
  expect(usage[0]?.inputTokens).toBeUndefined();
});
