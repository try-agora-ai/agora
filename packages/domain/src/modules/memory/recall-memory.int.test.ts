import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { scenario, TEXT } from "../../testing/memory-maintenance.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createRoom, postMessage } from "../rooms/index.ts";
import { admitRoomMemory } from "./admit-room-memory.ts";
import { contestMemory, eraseMemory, forgetMemory } from "./change-memory.ts";
import { maintainRoomMemory } from "./maintain-room-memory.ts";
import { recallMemory, renderMemory } from "./recall-memory.ts";
import { setRoomMemory, setWorkspaceRoomMemory } from "./set-room-memory.ts";

async function admitted() {
  const s = await scenario();
  s.deps.agentRuntime.willReply(JSON.stringify({ candidates: [s.candidate] })).willReply(JSON.stringify(s.verdict));
  await maintainRoomMemory(s.deps, s.actor, { throughSeq: s.seq });
  const read = await recallMemory(s.deps, s.auth, { roomId: s.roomId });
  if (!read.ok || !read.value[0]) throw Error("Missing admitted memory");
  return { ...s, item: read.value[0] };
}

// fails if: system admission is excluded for lacking a human confirmer, or kind/text/source boundaries are ignored
it("recalls automatic items with original sources, validity and optional filters", async () => {
  const s = await admitted();
  expect(s.item).toMatchObject({
    kind: "decision",
    snippet: TEXT,
    confirmedBy: null,
    status: "active",
    validFrom: "2026-11-01T12:00:00.000Z",
    sources: [{ seq: s.seq, at: "2026-11-10T12:00:00.000Z" }],
  });
  for (const input of [{ query: "unknown" }, { kind: "fact" as const }, { upTo: s.seq - 1 }]) {
    expect(await recallMemory(s.deps, s.auth, { roomId: s.roomId, ...input })).toEqual({ ok: true, value: [] });
  }
  expect((await recallMemory(s.deps, s.auth, { roomId: s.roomId, query: "BETA January", kind: "decision" })).ok).toBe(
    true,
  );
});

// fails if: a foreign workspace or a non-member can read memory, or a second Room sees this Room's items
it("isolates memory by current access, Room and workspace", async () => {
  const s = await admitted();
  const outsider = await ownerOfNewWorkspace(s.deps, { subject: "eve", name: "Eve", email: "eve@other.test" });
  const nonmember = await personIn(
    s.deps,
    s.auth.workspaceId,
    { subject: "bea", name: "Bea", email: "bea@acme.test" },
    "member",
  );
  for (const auth of [outsider.auth, nonmember.auth]) {
    expect(await recallMemory(s.deps, auth, { roomId: s.roomId })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
  }
  const other = await createRoom(s.deps, s.auth, { name: "Other" });
  if (!other.ok) throw Error(other.error.code);
  expect(await recallMemory(s.deps, s.auth, { roomId: other.value.id })).toEqual({ ok: true, value: [] });
});

// fails if: include_history brings contested/forgotten/erased memory back, or disabling memory still feeds a model
it.each(["contest", "forget", "erase", "room_off", "workspace_off"] as const)(
  "rechecks %s before the next memory read",
  async (operation) => {
    const s = await admitted();
    const input = { roomId: s.roomId, memoryId: s.item.versionId, eventId: randomUUID() };
    const result =
      operation === "contest"
        ? await contestMemory(s.deps, s.auth, input)
        : operation === "forget"
          ? await forgetMemory(s.deps, s.auth, input)
          : operation === "erase"
            ? await eraseMemory(s.deps, s.auth, input)
            : operation === "room_off"
              ? await setRoomMemory(s.deps, s.auth, { roomId: s.roomId, enabled: false })
              : await setWorkspaceRoomMemory(s.deps, s.auth, { enabled: false });
    expect(result.ok).toBe(true);
    expect(await recallMemory(s.deps, s.auth, { roomId: s.roomId, query: "beta", includeHistory: true })).toEqual({
      ok: true,
      value: [],
    });
  },
);

// fails if: unresolved alternatives are treated as current resolved decisions, or selecting one query hides its dispute
it("labels both sides of an unresolved conflict", async () => {
  const s = await admitted();
  const text = "The beta launch date is explicitly disputed";
  const posted = await postMessage(s.deps, s.auth, { roomId: s.roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw Error(posted.error.code);
  const conflict = await admitRoomMemory(s.deps, s.actor, {
    roomId: s.roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: text,
    conflictWithId: s.item.versionId,
    validFrom: s.deps.clock.now(),
    processedFromSeq: s.seq,
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
    extractor: { model: "extractor", version: "1", configuration: "one" },
    verifier: { model: "verifier", version: "1", configuration: "one" },
    verdict: "supported",
    validatedAt: s.deps.clock.now(),
  });
  expect(conflict.ok).toBe(true);
  const read = await recallMemory(s.deps, s.auth, { roomId: s.roomId, query: "beta" });
  if (!read.ok) throw Error(read.error.code);
  expect(read.value.map((item) => item.status)).toEqual(["conflicted", "conflicted"]);
  expect(read.value.every((item) => item.title === "CONFLICT — unresolved decision")).toBe(true);
  expect(renderMemory(read.value)).not.toContain("Current decision");
});

// fails if: history silently replaces the current version or changes stable chain identity
it("returns superseded history only when requested and keeps the stable item identity", async () => {
  const s = await admitted();
  const text = "We have agreed to launch the beta on 22 January";
  const posted = await postMessage(s.deps, s.auth, { roomId: s.roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw Error(posted.error.code);
  const changed = await admitRoomMemory(s.deps, s.actor, {
    roomId: s.roomId,
    eventId: randomUUID(),
    kind: "decision",
    statement: text,
    supersedesId: s.item.versionId,
    validFrom: s.deps.clock.now(),
    processedFromSeq: s.seq,
    processedThroughSeq: posted.value.event.seq,
    evidence: [{ seq: posted.value.event.seq, start: 0, end: text.length, quote: text }],
    extractor: { model: "extractor", version: "1", configuration: "one" },
    verifier: { model: "verifier", version: "1", configuration: "one" },
    verdict: "supported",
    validatedAt: s.deps.clock.now(),
  });
  expect(changed.ok).toBe(true);
  const current = await recallMemory(s.deps, s.auth, { roomId: s.roomId });
  expect(current.ok && current.value.map((item) => item.snippet)).toEqual([text]);
  const history = await recallMemory(s.deps, s.auth, { roomId: s.roomId, includeHistory: true });
  expect(history.ok && history.value.map((item) => [item.memoryId, item.status])).toEqual([
    [s.item.memoryId, "active"],
    [s.item.memoryId, "superseded"],
  ]);
  expect(history.ok && history.value[1]?.title).toBe("Historical decision");
});

// fails if: a previous successful recall caches access after the person is removed from the Room
it("revokes memory on the first read after a member leaves the Room", async () => {
  const s = await admitted();
  const { memberOfRoom } = await import("../../testing/runs.ts");
  const member = await memberOfRoom(s.deps, s.auth, s.roomId, { subject: "bea", email: "bea@acme.test", name: "Bea" });
  const before = await recallMemory(s.deps, member, { roomId: s.roomId });
  expect(before.ok && before.value).toHaveLength(1);
  const { removeRoomMember } = await import("../rooms/index.ts");
  expect(
    (await removeRoomMember(s.deps, s.auth, { roomId: s.roomId, userId: member.userId, eventId: randomUUID() })).ok,
  ).toBe(true);
  expect(await recallMemory(s.deps, member, { roomId: s.roomId, includeHistory: true })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
});
