import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { markMemory } from "../memory/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import type { RetrievedSource } from "./citations.ts";
import { queueRuns } from "./queue-runs.ts";
import { findRun } from "./runs.repo.ts";
import { runTools } from "./tool-gateway.ts";

async function scene() {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-11-10T12:00:00Z") } });
  const room = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@test.test", name: "Ada" },
    "We agreed to launch the zebra beta on Friday",
  );
  const marked = await markMemory(deps, room.owner, {
    roomId: room.roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: "We agreed to launch the zebra beta on Friday",
    sourceSeq: room.requestSeq,
  });
  if (!marked.ok) throw Error(marked.error.code);
  const [queued] = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });
  if (!queued) throw Error("Missing Run");
  const generation = await beginGeneration(deps, room.owner, { runId: queued.runId });
  if (!generation.ok) throw Error(generation.error.code);
  const run = await findRun(deps.db, room.owner, queued.runId);
  if (!run) throw Error("Missing Run");
  const received: RetrievedSource[] = [];
  const tools = await runTools(deps, room.owner, {
    ...run,
    runId: run.id,
    topK: 8,
    received,
    step: () => true,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 1000, maxMs: 2000 },
    onProgress: () => undefined,
  });
  return { deps, ...room, memoryId: marked.value.memoryId, run, received, tools };
}

// fails if: the tool ignores the explicit temporal filter and returns current memory
it("exposes both temporal axes and passes the requested date to memory", async () => {
  const s = await scene();
  const tool = s.tools.tools.find((tool) => tool.name === "recall_memory");
  const result = await tool?.execute(
    { query: "zebra", as_of: "2026-11-10T11:59:00Z", as_of_basis: "recorded" },
    new AbortController().signal,
  );
  expect(result?.resultCount).toBe(0);
  expect(result?.content).not.toContain("Friday");
  expect(tool).toHaveProperty("parameters.as_of");
  expect(tool).toHaveProperty("parameters.as_of_basis");
});

// fails if: G4 compares a historical lookup to today's snapshot instead of rechecking its temporal origin
it("posts a historical citation with its date and recording axis", async () => {
  const s = await scene();
  s.deps.clock = { now: () => new Date("2026-11-12T12:00:00Z") };
  await s.tools.tools
    .find((tool) => tool.name === "recall_memory")
    ?.execute(
      {
        query: "zebra",
        as_of: "2026-11-10T12:00:00Z",
        as_of_basis: "recorded",
      },
      new AbortController().signal,
    );
  expect(s.received[0]).toMatchObject({ asOf: "2026-11-10T12:00:00.000Z", asOfBasis: "recorded" });
  const { changeRunState } = await import("./change-run-state.ts");
  const { postRunReply } = await import("./post-run-reply.ts");
  await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
  expect(
    (
      await postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Then: Friday :cite[memory_${s.memoryId}]`,
        sources: s.received,
      })
    ).ok,
  ).toBe(true);
  const { listRoomEvents } = await import("../rooms/index.ts");
  const log = await listRoomEvents(s.deps, s.owner, { roomId: s.roomId, limit: 50 });
  const reply =
    log.ok && log.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply && reply.type === "message.posted" && reply.payload.citations?.[0]).toMatchObject({
    asOf: "2026-11-10T12:00:00.000Z",
    asOfBasis: "recorded",
  });
});

// fails if: a historical citation bypasses invalidation between lookup and posting
it.each(["contest", "forget", "erase", "room_off", "workspace_off"] as const)(
  "refuses a historical citation after %s",
  async (operation) => {
    const s = await scene();
    await s.tools.tools
      .find((tool) => tool.name === "recall_memory")
      ?.execute(
        {
          query: "zebra",
          as_of: "2026-11-10T12:00:00Z",
          as_of_basis: "recorded",
        },
        new AbortController().signal,
      );
    const memory = await import("../memory/index.ts");
    const input = { roomId: s.roomId, memoryId: s.memoryId, eventId: randomUUID() };
    if (operation === "contest") expect((await memory.contestMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "forget") expect((await memory.forgetMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "erase") expect((await memory.eraseMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "room_off")
      expect((await memory.setRoomMemory(s.deps, s.owner, { roomId: s.roomId, enabled: false })).ok).toBe(true);
    if (operation === "workspace_off")
      expect((await memory.setWorkspaceRoomMemory(s.deps, s.owner, { enabled: false })).ok).toBe(true);
    const { changeRunState } = await import("./change-run-state.ts");
    const { postRunReply } = await import("./post-run-reply.ts");
    await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
    expect(
      await postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Then: Friday :cite[memory_${s.memoryId}]`,
        sources: s.received,
      }),
    ).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  },
);

// fails if: unsupported axes or future timestamps silently fall back to a current lookup
it("rejects invalid temporal tool arguments without exposing current memory", async () => {
  const s = await scene();
  const tool = s.tools.tools.find((tool) => tool.name === "recall_memory");
  for (const filter of [
    { as_of: "2026-11-11T12:00:00Z" },
    { as_of: "2026-02-30T12:00:00Z" },
    { as_of_basis: "recorded" },
    { as_of: "2026-11-10T12:00:00Z", as_of_basis: "unknown" },
  ]) {
    const result = await tool?.execute({ query: "zebra", ...filter }, new AbortController().signal);
    expect(result?.resultCount).toBe(0);
    expect(result?.content).toContain("Invalid memory");
    expect(result?.content).not.toContain("Friday");
  }
});

// fails if: a Room without Collections or a cut conversation cannot recall and cite its legacy admitted memory
it("offers recall_memory and returns version refs, original message date and legacy attribution", async () => {
  const s = await scene();
  const tool = s.tools.tools.find((tool) => tool.name === "recall_memory");
  expect(tool).toBeDefined();
  const result = await tool?.execute({ query: "zebra", kind: "decision" }, new AbortController().signal);
  expect(result?.content).toContain(`ref="memory_${s.memoryId}"`);
  expect(result?.content).toContain(`seq="${s.requestSeq}" at="2026-11-10T12:00:00.000Z"`);
  expect(result?.content).toContain(`confirmed by user_${s.owner.userId}`);
  expect(s.received).toHaveLength(1);
});

// fails if: G4 treats a valid Room memory ref as an external document or loses the version/source citation
it("posts a cited memory version after checking its current origin", async () => {
  const s = await scene();
  await s.tools.tools
    .find((tool) => tool.name === "recall_memory")
    ?.execute({ query: "zebra" }, new AbortController().signal);
  const { changeRunState } = await import("./change-run-state.ts");
  const { postRunReply } = await import("./post-run-reply.ts");
  await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
  const result = await postRunReply(s.deps, s.owner, {
    runId: s.run.id,
    text: `Friday :cite[memory_${s.memoryId}]`,
    sources: s.received,
  });
  expect(result.ok).toBe(true);
  const { listRoomEvents } = await import("../rooms/index.ts");
  const log = await listRoomEvents(s.deps, s.owner, { roomId: s.roomId, limit: 50 });
  const reply =
    log.ok && log.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply && reply.type === "message.posted" && reply.payload.citations?.[0]).toMatchObject({
    sourceKind: "room_memory",
    versionId: s.memoryId,
    sources: [{ seq: s.requestSeq, at: "2026-11-10T12:00:00.000Z" }],
  });
});

// fails if: a stale ref remains citable after invalidation, disabling or forging the source's Room/workspace
it.each(["contest", "forget", "erase", "room_off", "workspace_off", "other_room", "other_workspace"] as const)(
  "rechecks %s between recall and post",
  async (operation) => {
    const s = await scene();
    const recall = s.tools.tools.find((tool) => tool.name === "recall_memory");
    await recall?.execute({ query: "zebra" }, new AbortController().signal);
    const memory = await import("../memory/index.ts");
    const input = { roomId: s.roomId, memoryId: s.memoryId, eventId: randomUUID() };
    if (operation === "contest") await memory.contestMemory(s.deps, s.owner, input);
    if (operation === "forget") await memory.forgetMemory(s.deps, s.owner, input);
    if (operation === "erase") await memory.eraseMemory(s.deps, s.owner, input);
    if (operation === "room_off") await memory.setRoomMemory(s.deps, s.owner, { roomId: s.roomId, enabled: false });
    if (operation === "workspace_off") await memory.setWorkspaceRoomMemory(s.deps, s.owner, { enabled: false });
    const sources = s.received.map((source) =>
      source.sourceKind !== "room_memory"
        ? source
        : {
            ...source,
            ...(operation === "other_room" ? { roomId: randomUUID() } : {}),
            ...(operation === "other_workspace" ? { workspaceId: randomUUID() } : {}),
          },
    );
    const { changeRunState } = await import("./change-run-state.ts");
    const { postRunReply } = await import("./post-run-reply.ts");
    await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
    expect(
      await postRunReply(s.deps, s.owner, { runId: s.run.id, text: `Friday :cite[memory_${s.memoryId}]`, sources }),
    ).toEqual({ ok: false, error: { code: "citation_outside_room" } });
    if (!operation.startsWith("other_")) {
      const next = await recall?.execute({ query: "zebra", include_history: "true" }, new AbortController().signal);
      expect(next?.resultCount).toBe(0);
      expect(next?.content).not.toContain("Friday");
    }
  },
);

// fails if: refs present in the prompt do not reach the generated reply's server-owned source registry
it("cites memory from the prompt without requiring another recall", async () => {
  const s = await scene();
  const { FakeAgentRuntime } = await import("../../testing/fakes/agent-runtime.ts");
  const runtime = new FakeAgentRuntime().willReply(`Friday :cite[memory_${s.memoryId}]`);
  const { generateRunReply } = await import("./generate-run-reply.ts");
  const result = await generateRunReply({ ...s.deps, agentRuntime: runtime }, s.owner, {
    runId: s.run.id,
    contextTokens: 1000,
    runWait: { pollMs: 1000, maxMs: 2000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  expect(runtime.calls[0]?.contextSuffix).toContain(`ref="memory_${s.memoryId}"`);
  expect(result.ok && result.value.kind === "finished" && result.value.sources?.[0]).toMatchObject({
    sourceKind: "room_memory",
    versionId: s.memoryId,
  });
});
