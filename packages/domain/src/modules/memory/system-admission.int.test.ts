import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createRoom, listRoomEvents, postMessage } from "../rooms/index.ts";
import { type AdmissionInput, admitRoomMemory, type MemorySystemActor } from "./admit-room-memory.ts";
import { listRoomMemory } from "./read-memory.ts";

const STATEMENT = "We launch the beta on 10 January";
async function scenario() {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-11-10T12:00:00Z") } });
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const room = await createRoom(deps, auth, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: STATEMENT });
  if (!posted.ok) throw new Error(posted.error.code);
  const source = posted.value.event;
  const actor: MemorySystemActor = { type: "room_memory", workspaceId: auth.workspaceId, roomId };
  const input: AdmissionInput = {
    roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: STATEMENT,
    validFrom: new Date("2026-11-01T12:00:00Z"),
    processedFromSeq: source.seq,
    processedThroughSeq: source.seq,
    evidence: [{ seq: source.seq, start: 0, end: STATEMENT.length, quote: STATEMENT }],
    extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
    verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
    verdict: "supported",
    validatedAt: deps.clock.now(),
  };
  return { deps, auth, roomId, source, actor, input };
}

// fails if: a supported system admission invents a human confirmer or loses source attribution and the two times
it("admits a validated item with primary evidence and no human confirmer", async () => {
  const { deps, auth, roomId, source, actor, input } = await scenario();
  const result = await admitRoomMemory(deps, actor, input);
  expect(result.ok).toBe(true);
  const memory = await listRoomMemory(deps, auth, { roomId });
  expect(memory.ok && memory.value.items).toMatchObject([
    {
      statement: STATEMENT,
      confirmedBy: null,
      validFrom: new Date("2026-11-01T12:00:00Z"),
      admission: {
        verdict: "supported",
        extractor: input.extractor,
        verifier: input.verifier,
        evidence: [
          { quote: STATEMENT, seq: source.seq, author: source.author, assertedAt: source.createdAt.toISOString() },
        ],
      },
    },
  ]);
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(events.ok && events.value.events.filter((e) => e.type.startsWith("memory.")).map((e) => e.author)).toEqual([
    { type: "system" },
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(STATEMENT);
});

// fails if: a correction rewrites the old text, closes it at recording time, or forks under concurrent corrections
it("a late correction closes validity at the assertion time and knowledge at admission time", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const first = await admitRoomMemory(deps, actor, input);
  expect(first.ok).toBe(true);
  const before = await listRoomMemory(deps, auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw new Error("Missing first item");
  const original = before.value.items[0];
  const correction = "We launch the beta on 17 January instead";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: correction });
  if (!posted.ok) throw new Error(posted.error.code);
  const result = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: correction,
    validFrom: new Date("2026-11-03T12:00:00Z"),
    supersedesId: original.id,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: correction.length, quote: correction }],
    processedThroughSeq: posted.value.event.seq,
    validatedAt: deps.clock.now(),
  });
  expect(result.ok).toBe(true);
  const current = await listRoomMemory(deps, auth, { roomId });
  expect(current.ok && current.value.items.map((item) => item.statement)).toEqual([correction]);
  const { readMemoryHistory } = await import("./read-memory.ts");
  const history = await readMemoryHistory(deps, auth, { roomId, memoryId: original.id });
  expect(history.ok && history.value.map((item) => [item.statement, item.status, item.validTo])).toEqual([
    [correction, "active", null],
    [STATEMENT, "superseded", new Date("2026-11-03T12:00:00Z")],
  ]);
  expect(history.ok && history.value[1]?.supersededAt).toEqual(current.ok && current.value.items[0]?.recordedAt);
});

// fails if: bypassing the application admits a system item with an empty evidence record
it("the database refuses system admission with fabricated empty evidence", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const listed = await listRoomMemory(deps, auth, { roomId });
  if (!listed.ok || !listed.value.items[0]) throw new Error("Missing item");
  await expect(
    deps.db.$client.query(
      "update memory_item set admission = jsonb_set(admission, '{evidence}', '[{}]'::jsonb) where workspace_id = $1 and id = $2",
      [auth.workspaceId, listed.value.items[0].id],
    ),
  ).rejects.toThrow();
});

// fails if: incompatible supported claims silently become two resolved decisions or replace each other by arrival order
it("records an unresolved conflict explicitly without choosing a winning decision", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const before = await listRoomMemory(deps, auth, { roomId });
  if (!before.ok || !before.value.items[0]) throw new Error("Missing first item");
  const first = before.value.items[0];
  const text = "We launch the beta on 17 January";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const conflict = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: text,
    conflictWithId: first.id,
    validatedAt: deps.clock.now(),
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
  });
  expect(conflict.ok).toBe(true);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.status)).toEqual(["conflicted", "conflicted"]);
  expect(panel.ok && panel.value.items.find((item) => item.id !== first.id)?.conflictWithId).toBe(first.id);
});

// fails if: a context consumer receives disputed, suspended or disabled memory from the read-only panel
it("context reads omit a contested item immediately while authorized panel reads preserve it", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const memory = await listRoomMemory(deps, auth, { roomId });
  if (!memory.ok || !memory.value.items[0]) throw new Error("Missing first item");
  const initial = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(initial.ok && initial.value.items.map((item) => item.statement)).toEqual([STATEMENT]);
  const { contestMemory } = await import("./change-memory.ts");
  expect(
    (await contestMemory(deps, auth, { roomId, memoryId: memory.value.items[0].id, eventId: randomUUID() })).ok,
  ).toBe(true);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items.map((item) => item.status)).toEqual(["suspended"]);
});

// fails if: automatic commitments lose the responsible person or the deadline validated by the maintainer
it("a supported commitment preserves its active assignee and deadline", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        kind: "commitment",
        assigneeUserId: auth.userId,
        dueAt: new Date("2026-12-01T12:00:00Z"),
      })
    ).ok,
  ).toBe(true);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toMatchObject([
    {
      assigneeUserId: auth.userId,
      dueAt: new Date("2026-12-01T12:00:00Z"),
    },
  ]);
});

// fails if: reprocessing cannot replace a suspended item with a new verified version
it("a verified correction creates a new version after a contest instead of reactivating the old text", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const memory = await listRoomMemory(deps, auth, { roomId });
  if (!memory.ok || !memory.value.items[0]) throw new Error("Missing first item");
  const memoryId = memory.value.items[0].id;
  const { contestMemory } = await import("./change-memory.ts");
  expect((await contestMemory(deps, auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  const correction = "We launch the beta on 17 January instead";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: correction });
  if (!posted.ok) throw new Error(posted.error.code);
  const result = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: correction,
    supersedesId: memoryId,
    validFrom: new Date("2026-11-03T12:00:00Z"),
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: correction.length, quote: correction }],
  });
  expect(result.ok).toBe(true);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items.map((item) => item.statement)).toEqual([correction]);
});

// fails if: admission still trusts model offsets instead of locating the first exact quote in the primary message
it("recalculates offsets for a literal quote at the persistence gate", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const result = await admitRoomMemory(deps, actor, {
    ...input,
    evidence: [{ seq: input.processedFromSeq, quote: STATEMENT, start: 999, end: 1000 }],
  });
  expect(result.ok).toBe(true);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items[0]?.admission?.evidence).toMatchObject([
    { start: 0, end: 32, quote: STATEMENT },
  ]);
});

// fails if: unverifiable spans, missing processors or a non-supporting verdict become admitted items
it.each([
  "empty_evidence",
  "fabricated_quote",
  "outside_batch",
  "unsupported",
  "ambiguous",
  "unversioned",
  "unconfigured",
  "future_validation",
])("refuses %s without an item or memory event", async (reason) => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const changed: AdmissionInput = { ...input, eventId: randomUUID() };
  const span = input.evidence[0];
  if (!span) throw new Error("Missing evidence fixture");
  if (reason === "empty_evidence") changed.evidence = [];
  if (reason === "fabricated_quote") changed.evidence = [{ ...span, quote: "An unsupported alternative claim" }];
  if (reason === "outside_batch") changed.processedFromSeq = input.processedThroughSeq + 1;
  if (reason === "unsupported") changed.verdict = "unsupported";
  if (reason === "ambiguous") changed.verdict = "ambiguous";
  if (reason === "unversioned") changed.verifier = { ...input.verifier, version: "" };
  if (reason === "unconfigured") changed.extractor = { ...input.extractor, configuration: "" };
  if (reason === "future_validation") changed.validatedAt = new Date("2027-01-01T00:00:00Z");
  const result = await admitRoomMemory(deps, actor, changed);
  expect(result.ok || result.error.code).toBe("invalid_evidence");
  expect(JSON.stringify(deps.logger.lines)).toContain("memory admission");
  expect(JSON.stringify(deps.logger.lines)).not.toContain(STATEMENT);
  const panel = await listRoomMemory(deps, auth, { roomId });
  expect(panel.ok && panel.value.items).toEqual([]);
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(events.ok && events.value.events.filter((event) => event.type.startsWith("memory."))).toEqual([]);
});

// fails if: a system identity, evidence or item from another Room/workspace is trusted by the commit gate
it("isolates system identities, evidence and versions between two workspaces and Rooms", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const other = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  const another = await createRoom(deps, auth, { name: "Other Room" });
  if (!another.ok) throw new Error(another.error.code);
  const source = await postMessage(deps, auth, {
    roomId: another.value.id,
    eventId: randomUUID(),
    text: "The separate Room has a different plan",
  });
  if (!source.ok) throw new Error(source.error.code);
  expect((await admitRoomMemory(deps, { ...actor, workspaceId: other.auth.workspaceId }, input)).ok).toBe(false);
  expect((await admitRoomMemory(deps, { ...actor, roomId: another.value.id }, input)).ok).toBe(false);
  const foreign = await admitRoomMemory(deps, actor, {
    ...input,
    evidence: [
      {
        seq: source.value.event.seq,
        start: 0,
        end: "The separate Room has a different plan".length,
        quote: "The separate Room has a different plan",
      },
    ],
  });
  expect(foreign.ok || foreign.error.code).toBe("invalid_evidence");
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const id = panel.value.items[0].id;
  const { contestMemory } = await import("./change-memory.ts");
  const { readMemoryHistory } = await import("./read-memory.ts");
  const results = [
    await listRoomMemory(deps, other.auth, { roomId }),
    await readMemoryHistory(deps, other.auth, { roomId, memoryId: id }),
    await contestMemory(deps, other.auth, { roomId, memoryId: id, eventId: randomUUID() }),
    await contestMemory(deps, auth, { roomId: another.value.id, memoryId: id, eventId: randomUUID() }),
  ];
  expect(results.map((result) => result.ok || result.error.code)).toEqual([
    "room_not_found",
    "room_not_found",
    "room_not_found",
    "memory_not_found",
  ]);
});

// fails if: retry duplicates an item, an event carries evidence text, or an earlier assertion displaces the current decision
it("absorbs exact retries and duplicates and refuses a stale backfill replacement", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const first = await admitRoomMemory(deps, actor, input);
  expect(first.ok && first.value.resent).toBe(false);
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const duplicate = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: STATEMENT.toUpperCase(),
  });
  expect(duplicate.ok || duplicate.error.code).toBe("duplicate");
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const stale = await admitRoomMemory(deps, actor, {
    ...input,
    eventId: randomUUID(),
    statement: "An older assertion about the launch",
    supersedesId: panel.value.items[0].id,
    validFrom: new Date("2026-10-01T00:00:00Z"),
  });
  expect(stale.ok || stale.error.code).toBe("stale_assertion");
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(
    events.ok && events.value.events.filter((event) => event.type.startsWith("memory.")).map((event) => event.payload),
  ).toEqual([{ memoryId: panel.value.items[0].id, kind: "decision", sourceSeqs: [input.processedFromSeq] }]);
});

// fails if: disabling the Room or workspace permits admission or context injection, or erases authorized reading
it.each(["room", "workspace"])(
  "disabling %s stops system admission and context use but preserves reading",
  async (scope) => {
    const { deps, auth, roomId, actor, input } = await scenario();
    expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
    const { setRoomMemory, setWorkspaceRoomMemory } = await import("./set-room-memory.ts");
    const set = scope === "room" ? setRoomMemory : setWorkspaceRoomMemory;
    expect((await set(deps, auth, { roomId, enabled: false })).ok).toBe(true);
    const blocked = await admitRoomMemory(deps, actor, {
      ...input,
      eventId: randomUUID(),
      statement: "Another supported statement for this Room",
    });
    expect(blocked.ok || blocked.error.code).toBe("memory_off");
    const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
    expect(context.ok && context.value.items).toEqual([]);
    const panel = await listRoomMemory(deps, auth, { roomId });
    expect(panel.ok && panel.value.items.map((item) => item.statement)).toEqual([STATEMENT]);
  },
);

// fails if: deleting an automatic chain leaves its literal evidence or any version usable, or deletes its original message
it("erases every automatic version and quote while preserving the original Room message", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  expect((await admitRoomMemory(deps, actor, input)).ok).toBe(true);
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const memoryId = panel.value.items[0].id;
  expect(
    (
      await admitRoomMemory(deps, actor, {
        ...input,
        eventId: randomUUID(),
        statement: "The beta launch is on 10 January",
        supersedesId: memoryId,
      })
    ).ok,
  ).toBe(true);
  const { eraseMemory } = await import("./change-memory.ts");
  expect((await eraseMemory(deps, auth, { roomId, memoryId, eventId: randomUUID() })).ok).toBe(true);
  const { readMemoryHistory } = await import("./read-memory.ts");
  const history = await readMemoryHistory(deps, auth, { roomId, memoryId });
  expect(history.ok && history.value.map((item) => [item.statement, item.admission, item.erased])).toEqual([
    ["", null, true],
    ["", null, true],
  ]);
  const context = await listRoomMemory(deps, auth, { roomId, forContext: true });
  expect(context.ok && context.value.items).toEqual([]);
  const events = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(events.ok && events.value.events.find((event) => event.type === "message.posted")?.payload).toEqual({
    text: STATEMENT,
  });
});

// fails if: sensitive evidence is copied into a derivative even though its normalized statement is harmless
it("refuses a sensitive literal quote even when the statement itself is safe", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const text = "The staging password: a harmless test fixture";
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  const result = await admitRoomMemory(deps, actor, {
    ...input,
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
  });
  expect(result.ok || result.error.code).toBe("sensitive");
});

// fails if: concurrent admissions duplicate statements or fork a version chain
it("serializes exact duplicates and concurrent corrections under the Room lock", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const duplicate = await Promise.all([
    admitRoomMemory(deps, actor, input),
    admitRoomMemory(deps, actor, { ...input, eventId: randomUUID() }),
  ]);
  expect(duplicate.map((result) => result.ok || result.error.code).sort()).toEqual(["duplicate", true]);
  const panel = await listRoomMemory(deps, auth, { roomId });
  if (!panel.ok || !panel.value.items[0]) throw new Error("Missing item");
  const memoryId = panel.value.items[0].id;
  const corrected = await Promise.all(
    ["A verified first correction of the launch", "A verified second correction of the launch"].map((statement) =>
      admitRoomMemory(deps, actor, { ...input, eventId: randomUUID(), statement, supersedesId: memoryId }),
    ),
  );
  expect(corrected.map((result) => result.ok || result.error.code).sort()).toEqual(["memory_not_found", true]);
  const { readMemoryHistory } = await import("./read-memory.ts");
  const history = await readMemoryHistory(deps, auth, { roomId, memoryId });
  expect(history.ok && history.value.map((item) => item.status)).toEqual(["active", "superseded"]);
});

// fails if: the new admission path bypasses the existing 150-item cap
it("refuses a system admission once the Room holds 150 live items", async () => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const { insertConfirmedItem } = await import("./memory.repo.ts");
  const { statementHash } = await import("./statement.ts");
  await deps.db.transaction(async (tx) => {
    for (let n = 0; n < 150; n++) {
      const statement = `Historical decision number ${n}`;
      await insertConfirmedItem(tx, auth, {
        id: randomUUID(),
        roomId,
        kind: "fact",
        statement,
        statementHash: statementHash(statement),
        rationale: null,
        sourceSeqs: [input.processedFromSeq],
        assigneeUserId: null,
        dueAt: null,
        supersedesId: null,
        at: deps.clock.now(),
      });
    }
  });
  const result = await admitRoomMemory(deps, actor, input);
  expect(result.ok || result.error.code).toBe("memory_full");
});

// fails if: a personal conversation starts receiving automatic Room items
it("never admits Room memory in a personal conversation", async () => {
  const { deps, auth, actor, input } = await scenario();
  const { createConversation } = await import("../rooms/index.ts");
  const conversation = await createConversation(deps, auth, { title: "Personal notes" });
  if (!conversation.ok) throw new Error(conversation.error.code);
  const roomId = conversation.value.id;
  const result = await admitRoomMemory(deps, { ...actor, roomId }, { ...input, roomId });
  expect(result.ok || result.error.code).toBe("room_not_found");
});

// fails if: an agent answer establishes a human decision or commitment on its own
it.each(["decision", "commitment"] as const)("an agent-only source cannot admit a %s", async (kind) => {
  const { deps, auth, roomId, actor, input } = await scenario();
  const { appendEvent } = await import("../rooms/index.ts");
  const source = await appendEvent(
    deps,
    auth,
    {
      roomId,
      eventId: randomUUID(),
      type: "message.posted",
      author: { type: "agent", id: randomUUID() },
      payload: { text: STATEMENT },
    },
    { authorize: async () => ({ ok: true, value: undefined }) },
  );
  if (!source.ok) throw new Error(source.error.code);
  const result = await admitRoomMemory(deps, actor, {
    ...input,
    kind,
    processedThroughSeq: source.value.event.seq,
    evidence: [{ seq: source.value.event.seq, start: 0, end: STATEMENT.length, quote: STATEMENT }],
  });
  expect(result.ok || result.error.code).toBe("invalid_evidence");
});
