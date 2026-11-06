import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { archiveRoom } from "./archive-room.ts";
import { createConversation, deleteConversation } from "./conversations.ts";
import { createRoom } from "./create-room.ts";
import { followRoom } from "./follow-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { postMessage } from "./post-message.ts";
import { changeReaction, listReactions } from "./reactions.ts";

async function scenario() {
  const deps = makeTestDeps();
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const created = await createRoom(deps, ada.auth, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const posted = await postMessage(deps, ada.auth, { roomId, eventId: randomUUID(), text: "Ready" });
  if (!posted.ok) throw new Error(posted.error.code);
  return { deps, ada: ada.auth, roomId, messageSeq: posted.value.event.seq };
}

// fails if: replacing or removing a reaction rewrites history or leaves the previous emoji visible
it("a person replaces and removes their reaction while every change stays in the log", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  for (const emoji of ["👍", "✅", null] as const) {
    expect((await changeReaction(deps, ada, { roomId, messageSeq, eventId: randomUUID(), emoji })).ok).toBe(true);
    expect(await listReactions(deps, ada, { roomId, seqs: [messageSeq] })).toEqual({
      ok: true,
      value: {
        lastSeq: expect.any(Number),
        reactions: emoji === null ? [] : [{ messageSeq, userId: ada.userId, emoji }],
      },
    });
  }
  const log = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  expect(log.ok && log.value.events.filter((e) => e.type === "reaction.changed").map((e) => e.payload.emoji)).toEqual([
    "👍",
    "✅",
    null,
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toMatch(/👍|✅/);
});

// fails if: resending a previous operation duplicates its event or resurrects an obsolete reaction
it("concurrent retries create one event and a late retry does not replace a newer choice", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const input = { roomId, messageSeq, eventId: randomUUID(), emoji: "👍" as const };
  const replies = await Promise.all(Array.from({ length: 8 }, () => changeReaction(deps, ada, input)));
  expect(replies.filter((r) => r.ok && !r.value.resent)).toHaveLength(1);
  expect(replies.every((r) => r.ok)).toBe(true);
  expect((await changeReaction(deps, ada, { ...input, eventId: randomUUID(), emoji: "✅" })).ok).toBe(true);
  expect((await changeReaction(deps, ada, input)).ok).toBe(true);
  expect(await listReactions(deps, ada, { roomId, seqs: [messageSeq] })).toEqual({
    ok: true,
    value: { lastSeq: expect.any(Number), reactions: [{ messageSeq, userId: ada.userId, emoji: "✅" }] },
  });
});

// fails if: a person of another workspace reads or changes a reaction, or a read-only owner can react
it("another workspace and a reader cannot react or read private reactions", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const other = await ownerOfNewWorkspace(
    deps,
    { subject: "other", email: "other@globex.test", name: "Other" },
    "Globex",
  );
  const reader = await personIn(
    deps,
    ada.workspaceId,
    { subject: "reader", email: "reader@acme.test", name: "Reader" },
    "owner",
  );
  const input = { roomId, messageSeq, eventId: randomUUID(), emoji: "👍" as const };
  expect(await changeReaction(deps, other.auth, input)).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await listReactions(deps, other.auth, { roomId, seqs: [messageSeq] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await changeReaction(deps, reader.auth, input)).toEqual({ ok: false, error: { code: "not_a_member" } });
});

// fails if: an archived Room accepts a reaction or a non-message becomes a reaction target
it("archiving rejects reactions and only a message can be their target", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const input = { roomId, messageSeq, eventId: randomUUID(), emoji: "👍" as const };
  expect(await changeReaction(deps, ada, { ...input, messageSeq: 999 })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect((await archiveRoom(deps, ada, { roomId, eventId: randomUUID() })).ok).toBe(true);
  expect(await changeReaction(deps, ada, input)).toEqual({ ok: false, error: { code: "room_archived" } });
});

// fails if: personal reactions are exposed to another owner, or deletion leaves them readable
it("only the owner reacts in their personal conversation and deletion hides its reactions", async () => {
  const { deps, ada } = await scenario();
  const made = await createConversation(deps, ada, {});
  if (!made.ok) throw new Error(made.error.code);
  const roomId = made.value.id;
  const posted = await postMessage(deps, ada, { roomId, eventId: randomUUID(), text: "Personal" });
  if (!posted.ok) throw new Error(posted.error.code);
  const messageSeq = posted.value.event.seq;
  expect((await changeReaction(deps, ada, { roomId, messageSeq, eventId: randomUUID(), emoji: "🙏" })).ok).toBe(true);
  const other = await personIn(
    deps,
    ada.workspaceId,
    { subject: "owner2", email: "owner2@acme.test", name: "Owner" },
    "owner",
  );
  expect(await listReactions(deps, other.auth, { roomId, seqs: [messageSeq] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect((await deleteConversation(deps, ada, { conversationId: roomId })).ok).toBe(true);
  expect(await listReactions(deps, ada, { roomId, seqs: [messageSeq] })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
});

// fails if: two people overwrite each other, or the existing live channel does not deliver reaction events
it("two people keep independent choices and a live reader sees the change", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const bea = await personIn(deps, ada.workspaceId, { subject: "bea", email: "bea@acme.test", name: "Bea" }, "member");
  const added = await addRoomMember(deps, ada, { roomId, eventId: randomUUID(), userId: bea.auth.userId }, entryAccess);
  if (!added.ok) throw new Error(added.error.code);
  const follow = await followRoom(deps, bea.auth, { roomId, streamId: randomUUID() });
  if (!follow.ok) throw new Error(follow.error.code);
  const received = Promise.withResolvers<unknown>();
  follow.value.start({
    deliver: async (_roomId, events) => {
      const reaction = events.find((e) => e.type === "reaction.changed");
      if (reaction) received.resolve(reaction);
    },
    end: async () => undefined,
    fail: (_roomId, error) => received.reject(error),
  });
  try {
    expect((await changeReaction(deps, ada, { roomId, messageSeq, eventId: randomUUID(), emoji: "👍" })).ok).toBe(true);
    expect(await received.promise).toMatchObject({
      type: "reaction.changed",
      author: { type: "user", id: ada.userId },
      payload: { messageSeq, emoji: "👍" },
    });
    expect((await changeReaction(deps, bea.auth, { roomId, messageSeq, eventId: randomUUID(), emoji: "✅" })).ok).toBe(
      true,
    );
    const read = await listReactions(deps, bea.auth, { roomId, seqs: [messageSeq] });
    expect(read.ok && read.value.reactions).toEqual(
      expect.arrayContaining([
        { messageSeq, userId: ada.userId, emoji: "👍" },
        { messageSeq, userId: bea.auth.userId, emoji: "✅" },
      ]),
    );
    expect(read.ok && read.value.reactions).toHaveLength(2);
    expect(deps.runLauncher.launched).toHaveLength(0);
  } finally {
    await follow.value.stop();
  }
});

// fails if: simultaneous choices by different people overwrite one another in the projection
it("two people choosing different reactions concurrently keep both choices", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const bea = await personIn(deps, ada.workspaceId, { subject: "bea", email: "bea@acme.test", name: "Bea" }, "member");
  const added = await addRoomMember(deps, ada, { roomId, eventId: randomUUID(), userId: bea.auth.userId }, entryAccess);
  if (!added.ok) throw new Error(added.error.code);
  const outcomes = await Promise.all([
    changeReaction(deps, ada, { roomId, messageSeq, eventId: randomUUID(), emoji: "👀" }),
    changeReaction(deps, bea.auth, { roomId, messageSeq, eventId: randomUUID(), emoji: "✅" }),
  ]);
  expect(outcomes.every((outcome) => outcome.ok && !outcome.value.resent)).toBe(true);
  const expected = [
    { messageSeq, userId: ada.userId, emoji: "👀" },
    { messageSeq, userId: bea.auth.userId, emoji: "✅" },
  ];
  for (const reader of [ada, bea.auth]) {
    const read = await listReactions(deps, reader, { roomId, seqs: [messageSeq] });
    expect(read.ok && read.value.reactions).toEqual(expect.arrayContaining(expected));
    expect(read.ok && read.value.reactions).toHaveLength(2);
  }
});

// fails if: racing replacements or withdrawals leave more than one choice, or disagree with the last committed seq
it("rapid different choices and withdrawals by one person match their last committed event", async () => {
  const { deps, ada, roomId, messageSeq } = await scenario();
  const choices = ["👍", "✅", "👀", null, "🙏", null] as const;
  const outcomes = await Promise.all(
    choices.map((emoji) => changeReaction(deps, ada, { roomId, messageSeq, eventId: randomUUID(), emoji })),
  );
  expect(outcomes.every((outcome) => outcome.ok && !outcome.value.resent)).toBe(true);
  expect(
    outcomes.flatMap((outcome) =>
      outcome.ok && outcome.value.event.type === "reaction.changed" ? [outcome.value.event.payload.emoji] : [],
    ),
  ).toEqual(["👍", "✅", "👀", null, "🙏", null]);
  const log = await listRoomEvents(deps, ada, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const changes = log.value.events.filter((event) => event.type === "reaction.changed");
  expect(changes.map((event) => event.seq)).toEqual([2, 3, 4, 5, 6, 7]);
  const latest = changes.at(-1);
  if (!latest) throw new Error("No committed reaction");
  const read = await listReactions(deps, ada, { roomId, seqs: [messageSeq] });
  expect(read.ok && read.value.reactions).toEqual(
    latest.payload.emoji === null ? [] : [{ messageSeq, userId: ada.userId, emoji: latest.payload.emoji }],
  );
});
