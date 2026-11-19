import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { markMemory } from "../memory/index.ts";
import { createConversation } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import type { RetrievedSource } from "./citations.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { buildRunContext } from "./run-context.ts";
import { findRun } from "./runs.repo.ts";
import { runTools } from "./tool-gateway.ts";

async function scene() {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-11-10T12:00:00Z") } });
  const room = await roomWithAgent(
    deps,
    { subject: "ada", email: "ada@test.test", name: "Ada" },
    "We launch the zebra beta on Friday",
  );
  const marked = await markMemory(deps, room.owner, {
    roomId: room.roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: "We launch the zebra beta on Friday",
    sourceSeq: room.requestSeq,
  });
  if (!marked.ok) throw Error(marked.error.code);
  const conversation = await createConversation(deps, room.owner, {});
  if (!conversation.ok) throw Error(conversation.error.code);
  await postMessageAndRequestRuns(deps, room.owner, {
    roomId: conversation.value.id,
    eventId: randomUUID(),
    text: "What did we decide?",
  });
  const queued = deps.runLauncher.launched.find((run) => run.roomId === conversation.value.id);
  if (!queued) throw Error("Missing personal Run");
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
  const context = () => buildRunContext(deps, room.owner, { runId: run.id, contextTokens: 10_000 });
  const recall = (args: Record<string, string> = { query: "zebra", scope: "my_rooms" }) =>
    tools.tools.find((tool) => tool.name === "recall_memory")?.execute(args, new AbortController().signal);
  return { deps, ...room, run, received, tools, context, recall, memoryId: marked.value.memoryId };
}

// fails if: Metis cannot read and recall decisions from the person's current Rooms, with the original source
it("assembles and recalls current Room decisions in the personal conversation", async () => {
  const s = await scene();
  const context = await s.context();
  expect(context.ok && context.value.systemPrompt).toContain("We launch the zebra beta on Friday");
  const recalled = await s.recall();
  expect(recalled?.content).toContain(`ref="memory_${s.memoryId}"`);
  expect(recalled?.content).toContain(`seq="${s.requestSeq}" at="2026-11-10T12:00:00.000Z"`);
  expect(s.received).toHaveLength(1);
});

// fails if: a historical my_rooms request silently returns today's decisions instead of an explicit limitation
it("explains that historical recall is available only within a Room without returning current decisions", async () => {
  const s = await scene();
  for (const filter of [
    { as_of: "2026-11-10T12:00:00Z" },
    { as_of: "2026-11-10T12:00:00Z", as_of_basis: "recorded" },
    { as_of_basis: "recorded" },
  ]) {
    const recalled = await s.recall({ query: "zebra", scope: "my_rooms", ...filter });
    expect(recalled?.resultCount).toBe(0);
    expect(recalled?.content).toBe("Historical memory queries are available only within a Room: nothing was read.");
    expect(recalled?.content).not.toContain("Friday");
    expect(s.received).toEqual([]);
  }
});

// fails if: G4 treats a valid decision from a current Room as an outside citation in a Metis reply
it("posts a current Room decision with its original version and source", async () => {
  const s = await scene();
  await s.recall();
  const { changeRunState } = await import("./change-run-state.ts");
  const { postRunReply } = await import("./post-run-reply.ts");
  const { listRoomEvents } = await import("../rooms/index.ts");
  await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
  const result = await postRunReply(s.deps, s.owner, {
    runId: s.run.id,
    text: `Friday :cite[memory_${s.memoryId}]`,
    sources: s.received,
  });
  expect(result.ok).toBe(true);
  const log = await listRoomEvents(s.deps, s.owner, { roomId: s.run.roomId, limit: 50 });
  const reply =
    log.ok && log.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply && reply.type === "message.posted" && reply.payload.citations?.[0]).toMatchObject({
    sourceKind: "room_memory",
    roomId: s.roomId,
    versionId: s.memoryId,
    sources: [{ seq: s.requestSeq, at: "2026-11-10T12:00:00.000Z" }],
  });
});

// fails if: a Room agent is offered or can request the cross-Room scope reserved for Metis
it("does not offer my_rooms to a Room agent and refuses a forged scope", async () => {
  const s = await scene();
  const { queueRuns } = await import("./queue-runs.ts");
  const [queued] = await queueRuns(s.deps, s.owner, {
    roomId: s.roomId,
    triggerSeq: s.requestSeq,
    agentIds: [s.agentId],
  });
  if (!queued) throw Error("Missing Room Run");
  const run = await findRun(s.deps.db, s.owner, queued.runId);
  if (!run) throw Error("Missing Run");
  const tools = await runTools(s.deps, s.owner, {
    ...run,
    runId: run.id,
    topK: 8,
    received: [],
    step: () => true,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 1000, maxMs: 2000 },
    onProgress: () => undefined,
  });
  const tool = tools.tools.find((tool) => tool.name === "recall_memory");
  expect(JSON.stringify(tool && "parameters" in tool ? tool.parameters : {})).not.toContain("my_rooms");
  expect((await tool?.execute({ query: "zebra", scope: "my_rooms" }, new AbortController().signal))?.resultCount).toBe(
    0,
  );
});

async function revoke(s: Awaited<ReturnType<typeof scene>>, operation: "remove" | "suspend") {
  const rooms = await import("../rooms/index.ts");
  if (operation === "suspend") {
    await s.deps.db.transaction(async (tx) => {
      await rooms.lockRoom(tx, s.owner, s.roomId);
      const result = await rooms.changeMemberAccessIn(tx, s.deps, s.owner, "member.suspended", {
        roomId: s.roomId,
        userId: s.owner.userId,
        name: "Ada",
        collections: [],
        author: { type: "system" },
      });
      expect(result).not.toBeNull();
    });
    return;
  }
  const { personIn } = await import("../../testing/people.ts");
  const { entryAccess } = await import("../library/index.ts");
  const other = await personIn(
    s.deps,
    s.owner.workspaceId,
    { subject: "bea", email: "bea@test.test", name: "Bea" },
    "member",
  );
  expect(
    (
      await rooms.addRoomMember(
        s.deps,
        s.owner,
        { roomId: s.roomId, eventId: randomUUID(), userId: other.auth.userId },
        entryAccess,
      )
    ).ok,
  ).toBe(true);
  expect(
    (
      await rooms.changeMemberRole(s.deps, s.owner, {
        roomId: s.roomId,
        eventId: randomUUID(),
        userId: other.auth.userId,
        role: "admin",
      })
    ).ok,
  ).toBe(true);
  expect(
    (await rooms.removeRoomMember(s.deps, s.owner, { roomId: s.roomId, eventId: randomUUID(), userId: s.owner.userId }))
      .ok,
  ).toBe(true);
}

// fails if: a removed/suspended Owner keeps receiving or citing decisions through Metis's previous membership set
it.each(["remove", "suspend"] as const)(
  "rechecks %s after assembly, at recall and before posting a citation",
  async (operation) => {
    const s = await scene();
    const initial = await s.context();
    expect(initial.ok && initial.value.systemPrompt).toContain("We launch the zebra beta on Friday");
    expect((await s.recall())?.resultCount).toBe(1);
    await revoke(s, operation);
    const next = await s.recall();
    expect(next?.resultCount).toBe(0);
    expect(next?.content).not.toContain("Friday");
    const context = await s.context();
    expect(context.ok && context.value.systemPrompt).not.toContain("We launch the zebra beta on Friday");
    const { changeRunState } = await import("./change-run-state.ts");
    const { postRunReply } = await import("./post-run-reply.ts");
    await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
    expect(
      await postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Friday :cite[memory_${s.memoryId}]`,
        sources: s.received,
      }),
    ).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  },
);

// fails if: Metis includes non-participating Rooms, a restricted Room, or another workspace, even for an Owner
it("reads only current memberships and never copies them into personal memory", async () => {
  const s = await scene();
  const { personIn, ownerOfNewWorkspace } = await import("../../testing/people.ts");
  const { createRoom, postMessage } = await import("../rooms/index.ts");
  const other = await personIn(
    s.deps,
    s.owner.workspaceId,
    { subject: "bea", email: "bea@test.test", name: "Bea" },
    "member",
  );
  const stranger = await ownerOfNewWorkspace(s.deps, { subject: "cy", email: "cy@test.test", name: "Cy" });
  const { createCollection, grantAccess } = await import("../library/index.ts");
  const { createAgent } = await import("../agents/index.ts");
  const { addRoomAgent } = await import("../rooms/index.ts");
  const restricted = await createCollection(s.deps, s.owner, { name: "Restricted plans", items: [] });
  if (!restricted.ok) throw Error(restricted.error.code);
  expect(
    (await grantAccess(s.deps, s.owner, { collectionId: restricted.value.id, userId: other.auth.userId })).ok,
  ).toBe(true);
  for (const auth of [other.auth, stranger.auth]) {
    const room = await createRoom(s.deps, auth, { name: "Restricted launch" });
    if (!room.ok) throw Error(room.error.code);
    // ADR-0082: the Room requires the Collection its agent knows.
    if (auth.workspaceId === s.owner.workspaceId) {
      const keeper = await createAgent(s.deps, s.owner, {
        name: "Keeper",
        description: "Keeps the plans",
        instructions: "Answer in one sentence.",
        model: "test-small",
        collectionIds: [restricted.value.id],
      });
      if (!keeper.ok) throw Error(keeper.error.code);
      const added = await addRoomAgent(s.deps, auth, {
        roomId: room.value.id,
        eventId: randomUUID(),
        agentId: keeper.value.id,
      });
      expect(added.ok).toBe(true);
    }
    const source = await postMessage(s.deps, auth, {
      roomId: room.value.id,
      eventId: randomUUID(),
      text: "The zebra private canary launches on Monday",
    });
    if (!source.ok) throw Error(source.error.code);
    const marked = await markMemory(s.deps, auth, {
      roomId: room.value.id,
      eventId: randomUUID(),
      kind: "decision",
      statement: "The zebra private canary launches on Monday",
      sourceSeq: source.value.event.seq,
    });
    expect(marked.ok).toBe(true);
  }
  const recalled = await s.recall();
  expect(recalled?.resultCount).toBe(1);
  expect(recalled?.content).toContain("Friday");
  expect(recalled?.content).not.toContain("private canary");
  const context = await s.context();
  expect(context.ok && context.value.systemPrompt).not.toContain("private canary");
  // ADR-0111: no personal-memory reader exists yet; inspect the absence of writes at the storage boundary.
  const personal = await s.deps.db.$client.query(
    "select id from memory_item where workspace_id = $1 and scope = 'personal'",
    [s.owner.workspaceId],
  );
  expect(personal.rows).toEqual([]);
});

// fails if: invalidated Room memory is still served from a previous assembly or admitted into the final citation
it.each(["contest", "forget", "erase", "room_off", "workspace_off"] as const)(
  "rechecks %s after the first read",
  async (operation) => {
    const s = await scene();
    expect((await s.recall())?.resultCount).toBe(1);
    const memory = await import("../memory/index.ts");
    const input = { roomId: s.roomId, memoryId: s.memoryId, eventId: randomUUID() };
    if (operation === "contest") expect((await memory.contestMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "forget") expect((await memory.forgetMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "erase") expect((await memory.eraseMemory(s.deps, s.owner, input)).ok).toBe(true);
    if (operation === "room_off")
      expect((await memory.setRoomMemory(s.deps, s.owner, { roomId: s.roomId, enabled: false })).ok).toBe(true);
    if (operation === "workspace_off")
      expect((await memory.setWorkspaceRoomMemory(s.deps, s.owner, { enabled: false })).ok).toBe(true);
    expect((await s.recall())?.resultCount).toBe(0);
    const context = await s.context();
    expect(context.ok && context.value.systemPrompt).not.toContain("We launch the zebra beta on Friday");
    const { changeRunState } = await import("./change-run-state.ts");
    const { postRunReply } = await import("./post-run-reply.ts");
    await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
    expect(
      await postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Friday :cite[memory_${s.memoryId}]`,
        sources: s.received,
      }),
    ).toEqual({ ok: false, error: { code: "citation_outside_room" } });
  },
);

async function admit(
  s: Awaited<ReturnType<typeof scene>>,
  statement: string,
  kind: "decision" | "commitment" | "fact" | "open_question",
  conflictWithId?: string,
) {
  const { postMessage } = await import("../rooms/index.ts");
  const { admitRoomMemory } = await import("../memory/index.ts");
  const posted = await postMessage(s.deps, s.owner, { roomId: s.roomId, eventId: randomUUID(), text: statement });
  if (!posted.ok) throw Error(posted.error.code);
  const seq = posted.value.event.seq;
  const admitted = await admitRoomMemory(
    s.deps,
    { type: "room_memory", workspaceId: s.owner.workspaceId, roomId: s.roomId },
    {
      roomId: s.roomId,
      eventId: randomUUID(),
      kind,
      statement,
      validFrom: s.deps.clock.now(),
      processedFromSeq: seq,
      processedThroughSeq: seq,
      evidence: [{ seq, start: 0, end: statement.length, quote: statement }],
      extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
      verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
      verdict: "supported",
      validatedAt: s.deps.clock.now(),
      ...(conflictWithId ? { conflictWithId } : {}),
    },
  );
  if (!admitted.ok) throw Error(admitted.error.code);
  if (admitted.value.event.type !== "memory.admitted") throw Error("Missing admission event");
  return { memoryId: admitted.value.event.payload.memoryId, seq };
}

// fails if: automatic commitments need an invented confirmer, or archived Rooms and post-Run decisions are excluded
it("cites an automatic commitment from an archived current Room without inventing a confirmer", async () => {
  const s = await scene();
  const { archiveRoom, createRoom, listRoomEvents } = await import("../rooms/index.ts");
  const room = await createRoom(s.deps, s.owner, { name: "Roadmap" });
  if (!room.ok) throw Error(room.error.code);
  const automatic = await admit(
    { ...s, roomId: room.value.id },
    "Ada will deliver the zebra roadmap on Monday",
    "commitment",
  );
  expect((await archiveRoom(s.deps, s.owner, { roomId: room.value.id, eventId: randomUUID() })).ok).toBe(true);
  const result = await s.recall({ query: "roadmap", scope: "my_rooms", kind: "commitment" });
  expect(result?.resultCount).toBe(1);
  expect(result?.content).toContain(`room="room_${room.value.id}"`);
  expect(result?.content).not.toContain("confirmed by");
  const { changeRunState } = await import("./change-run-state.ts");
  const { postRunReply } = await import("./post-run-reply.ts");
  await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
  expect(
    (
      await postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Monday :cite[memory_${automatic.memoryId}]`,
        sources: s.received,
      })
    ).ok,
  ).toBe(true);
  const log = await listRoomEvents(s.deps, s.owner, { roomId: s.run.roomId, limit: 50 });
  const reply =
    log.ok && log.value.events.find((event) => event.type === "message.posted" && event.author.type === "agent");
  expect(reply && reply.type === "message.posted" && reply.payload.citations?.[0]).toMatchObject({
    sourceKind: "room_memory",
    kind: "commitment",
    confirmedBy: null,
    versionId: automatic.memoryId,
    sources: [{ seq: automatic.seq, at: "2026-11-10T12:00:00.000Z" }],
  });
});

// fails if: fact/question items or superseded history escape the decisions/commitments-only personal scope
it("excludes facts, questions and history requests from the decisions scope", async () => {
  const s = await scene();
  await admit(s, "The zebra design document contains three diagrams", "fact");
  await admit(s, "Who will present the zebra results to the board?", "open_question");
  expect((await s.recall())?.resultCount).toBe(1);
  expect((await s.recall({ query: "zebra", scope: "my_rooms", kind: "fact" }))?.resultCount).toBe(0);
  expect((await s.recall({ query: "zebra", scope: "my_rooms", kind: "open_question" }))?.resultCount).toBe(0);
  expect((await s.recall({ query: "zebra", scope: "my_rooms", include_history: "true" }))?.resultCount).toBe(0);
  const context = await s.context();
  expect(context.ok && context.value.systemPrompt).not.toContain("three diagrams");
  expect(context.ok && context.value.systemPrompt).not.toContain("present the zebra");
});

// fails if: conflicting admitted decisions become an unqualified resolved answer in my_rooms
it("labels both sides of an admitted conflict as unresolved", async () => {
  const s = await scene();
  await admit(s, "We launch the zebra beta on Monday instead", "decision", s.memoryId);
  const result = await s.recall();
  expect(result?.resultCount).toBe(2);
  expect(result?.content.match(/CONFLICT — unresolved/g)).toHaveLength(2);
  expect(result?.content).toContain("Friday");
  expect(result?.content).toContain("Monday");
});

// fails if: revocation can commit while a citation is being posted without G4 serializing on the source Room
it("waits for a concurrent source suspension and refuses the stale citation", async () => {
  const s = await scene();
  expect((await s.recall())?.resultCount).toBe(1);
  const { changeRunState } = await import("./change-run-state.ts");
  const { postRunReply } = await import("./post-run-reply.ts");
  const { changeMemberAccessIn, lockRoom } = await import("../rooms/index.ts");
  const { startAndWait } = await import("../../testing/locks.ts");
  await changeRunState(s.deps, s.owner, { runId: s.run.id, status: "working" });
  const waiting = await s.deps.db.transaction(async (tx) => {
    await lockRoom(tx, s.owner, s.roomId);
    const post = await startAndWait(1, () =>
      postRunReply(s.deps, s.owner, {
        runId: s.run.id,
        text: `Friday :cite[memory_${s.memoryId}]`,
        sources: s.received,
      }),
    );
    expect(
      await changeMemberAccessIn(tx, s.deps, s.owner, "member.suspended", {
        roomId: s.roomId,
        userId: s.owner.userId,
        name: "Ada",
        collections: [],
        author: { type: "system" },
      }),
    ).not.toBeNull();
    return post;
  });
  expect(await waiting.pending).toEqual({ ok: false, error: { code: "citation_outside_room" } });
});

// fails if: a resumed transcript keeps memory after source membership is revoked, or a valid resume is always discarded
it.each([false, true])("rechecks current Rooms before resuming a transcript, revoked=%s", async (revoked) => {
  const s = await scene();
  expect((await s.recall())?.resultCount).toBe(1);
  if (revoked) await revoke(s, "suspend");
  const { FakeAgentRuntime } = await import("../../testing/fakes/agent-runtime.ts");
  const { generateRunReply } = await import("./generate-run-reply.ts");
  const runtime = revoked
    ? new FakeAgentRuntime().willReply("New context")
    : new FakeAgentRuntime().willResume(() => "Resumed");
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
    resume: {
      transcript: { messages: ["We launch the zebra beta on Friday"], pausedCallId: "paused" },
      result: "Approved",
      sources: s.received,
      permissionsVersion: s.run.permissionsVersion ?? 0,
    },
  });
  expect(result.ok && result.value.kind === "finished" && result.value.text).toBe(revoked ? "New context" : "Resumed");
  expect(runtime.resumedWith).toEqual(revoked ? [] : ["Approved"]);
  if (revoked) expect(runtime.calls[0]?.systemPrompt).not.toContain("We launch the zebra beta on Friday");
});
