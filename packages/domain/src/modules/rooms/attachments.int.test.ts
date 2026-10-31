import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember } from "./add-room-member.ts";
import { archiveRoom } from "./archive-room.ts";
import { openAttachment, uploadAttachment } from "./attachments.ts";
import { createRoom } from "./create-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { postMessage } from "./post-message.ts";

// #709: a file sent with a message of a Room. Kept by the Connectors (faked here), opened by whoever reads the Room.

type TestDeps = ReturnType<typeof makeTestDeps>;

let eventCounter = 0;
const nextEventId = () => {
  eventCounter += 1;
  return `0199e5c2-7f3a-7b4c-8d5e-${eventCounter.toString().padStart(12, "0")}`;
};

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const maya = { subject: "google-maya", email: "maya@acme.test", name: "Maya" };
const zed = { subject: "google-zed", email: "zed@other.test", name: "Zed" };

const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text));

async function roomOf(deps: TestDeps, auth: AuthContext, name = "Launch"): Promise<string> {
  const room = await createRoom(deps, auth, { name });
  if (!room.ok) throw new Error(room.error.code);
  return room.value.id;
}

async function attach(deps: TestDeps, auth: AuthContext, roomId: string, name = "Plan.md") {
  const sent = await uploadAttachment(deps, auth, { roomId, name, content: bytes("# Plan") });
  if (!sent.ok) throw new Error(sent.error.code);
  return sent.value;
}

// fails if: the attachment does not go with the message, or the message names it differently from what was sent
it("an attachment sent to the Room goes with the message, by name, type and size", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);

  const sent = await attach(deps, auth, roomId, "Plan.md");
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: nextEventId(),
    text: "See the plan",
    attachments: [sent.id],
  });

  expect(posted.ok).toBe(true);
  const page = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  const message = page.value.events.find((event) => event.type === "message.posted");
  expect(message?.payload).toEqual({
    text: "See the plan",
    attachments: [{ id: sent.id, name: "Plan.md", kind: "md", sizeBytes: 6 }],
  });
});

// fails if: a file over 10 MB, or of a type an agent cannot read, is kept
it.each([
  ["a file over 10 MB", "Big.pdf", 10 * 1024 * 1024 + 1, "file_too_large"],
  ["a script", "run.sh", 10, "file_type_not_supported"],
  ["a file without a type", "README", 10, "file_type_not_supported"],
  // #709 review: the Connectors keep a name of at most 255 characters.
  ["a file named past 255 characters", `${"a".repeat(253)}.md`, 10, "file_name_too_long"],
])("%s is refused", async (_case, name, size, code) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);

  const sent = await uploadAttachment(deps, auth, { roomId, name, content: new Uint8Array(size) });

  expect(sent).toEqual({ ok: false, error: { code } });
});

// fails if: a file of exactly 10 MB, an image named in capitals, or a name of 255 characters is refused
it("a file of exactly 10 MB, an image named in capitals and a name of 255 characters are kept", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);

  const pdf = await uploadAttachment(deps, auth, {
    roomId,
    name: "Big.pdf",
    content: new Uint8Array(10 * 1024 * 1024),
  });
  const photo = await uploadAttachment(deps, auth, { roomId, name: "Board.JPEG", content: new Uint8Array(3) });
  const named = await uploadAttachment(deps, auth, {
    roomId,
    name: `${"a".repeat(252)}.md`,
    content: new Uint8Array(3),
  });

  expect([pdf.ok && pdf.value.kind, photo.ok && photo.value.kind, named.ok && named.value.name.length]).toEqual([
    "pdf",
    "jpg",
    255,
  ]);
});

// fails if: someone who cannot write in the Room sends a file to it, or one of another workspace learns it exists
it("only who may write in the Room sends a file to it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, zed, "Other");
  const reader = await personIn(deps, owner.auth.workspaceId, maya, "owner");
  const roomId = await roomOf(deps, owner.auth);
  const archived = await roomOf(deps, owner.auth, "Old");
  await archiveRoom(deps, owner.auth, { roomId: archived, eventId: nextEventId() });
  const content = bytes("x");

  expect([
    await uploadAttachment(deps, outsider.auth, { roomId, name: "a.md", content }),
    await uploadAttachment(deps, reader.auth, { roomId, name: "a.md", content }),
    await uploadAttachment(deps, owner.auth, { roomId: archived, name: "a.md", content }),
  ]).toEqual([
    { ok: false, error: { code: "room_not_found" } },
    { ok: false, error: { code: "not_a_member" } },
    { ok: false, error: { code: "room_archived" } },
  ]);
});

// fails if: a message names a file of another Room, or of another workspace, and it goes with it
it("a message naming a file not sent to its Room is refused, and nothing is written", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, zed, "Other");
  const roomId = await roomOf(deps, auth);
  const otherRoom = await roomOf(deps, auth, "Other");
  const elsewhere = await roomOf(deps, outsider.auth, "Elsewhere");
  const ofOtherRoom = await attach(deps, auth, otherRoom);
  const ofOtherWorkspace = await attach(deps, outsider.auth, elsewhere);

  const posts = [
    await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: "a", attachments: [ofOtherRoom.id] }),
    await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: "b", attachments: [ofOtherWorkspace.id] }),
  ];

  expect(posts).toEqual([
    { ok: false, error: { code: "attachment_not_found" } },
    { ok: false, error: { code: "attachment_not_found" } },
  ]);
  const page = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  expect(page.ok && page.value.events.filter((event) => event.type === "message.posted")).toEqual([]);
});

// fails if: whoever reads the Room cannot open its file, or one of another workspace or Room can
it("whoever reads the Room opens its file; another workspace, or another Room, gets not found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, maya, "member");
  const outsider = await ownerOfNewWorkspace(deps, zed, "Other");
  const roomId = await roomOf(deps, owner.auth);
  const otherRoom = await roomOf(deps, owner.auth, "Other");
  const sent = await attach(deps, owner.auth, roomId);

  const outsiderOpens = await openAttachment(deps, outsider.auth, { roomId, fileId: sent.id });
  const memberBefore = await openAttachment(deps, member.auth, { roomId, fileId: sent.id });
  await addRoomMember(deps, owner.auth, { roomId, userId: member.auth.userId, eventId: nextEventId() }, entryAccess);
  const memberAfter = await openAttachment(deps, member.auth, { roomId, fileId: sent.id });
  const wrongRoom = await openAttachment(deps, owner.auth, { roomId: otherRoom, fileId: sent.id });
  const unknown = await openAttachment(deps, owner.auth, { roomId, fileId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3ff" });

  expect([outsiderOpens, memberBefore, wrongRoom]).toEqual([
    { ok: false, error: { code: "room_not_found" } },
    { ok: false, error: { code: "room_not_found" } },
    { ok: false, error: { code: "attachment_not_found" } },
  ]);
  expect(unknown).toEqual({ ok: false, error: { code: "attachment_not_found" } });
  expect(memberAfter).toEqual({ ok: true, value: `http://blobs.test/attachments/${sent.id}` });
});

// fails if: a message with a mention and a file is read back without either
it("a message with a mention and a file is read back with both", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);
  const sent = await attach(deps, auth, roomId);
  const mention = { type: "user" as const, id: auth.userId };

  await postMessage(deps, auth, {
    roomId,
    eventId: nextEventId(),
    text: "@Ada see",
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: 4 }],
    attachments: [sent.id, sent.id],
  });

  const page = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.find((event) => event.type === "message.posted")?.payload).toEqual({
    text: "@Ada see",
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: 4 }],
    attachments: [{ id: sent.id, name: "Plan.md", kind: "md", sizeBytes: 6 }],
  });
});

// fails if: a type of the founder's list is not told by the file's name, in any case, or by its last extension only
it.each([
  ["Board.png", "png"],
  ["Board.jpg", "jpg"],
  ["Board.jpeg", "jpg"],
  ["Board.gif", "gif"],
  ["Board.webp", "webp"],
  ["Deck.pdf", "pdf"],
  ["Notes.txt", "txt"],
  ["Plan.md", "md"],
  ["Plan.markdown", "md"],
  ["Sales.csv", "csv"],
  ["Brief.docx", "docx"],
  ["Deck.pptx", "pptx"],
  ["Model.XLSX", "xlsx"],
  ["Plan.v2.md", "md"],
])("%s is kept as %s", async (name, kind) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);

  const sent = await uploadAttachment(deps, auth, { roomId, name, content: bytes("x") });

  expect(sent.ok && sent.value.kind).toBe(kind);
});

// fails if: a name ending in a dot, or a type hidden before another extension, passes as a type
it.each(["Plan.md.sh", "Plan."])("%s is refused", async (name) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);

  const sent = await uploadAttachment(deps, auth, { roomId, name, content: bytes("x") });

  expect(sent).toEqual({ ok: false, error: { code: "file_type_not_supported" } });
});

// fails if: the files of a message lose the order they were named in, repeat, or a message without files gains a list
it("two files go in the order the message names them, and a message without files has none", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);
  const first = await attach(deps, auth, roomId, "First.md");
  const second = await attach(deps, auth, roomId, "Second.md");

  await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: "both", attachments: [second.id, first.id] });
  await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: "none" });

  const page = await listRoomEvents(deps, auth, { roomId, limit: 50 });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.events.filter((event) => event.type === "message.posted").map((event) => event.payload)).toEqual([
    {
      text: "both",
      attachments: [
        { id: second.id, name: "Second.md", kind: "md", sizeBytes: 6 },
        { id: first.id, name: "First.md", kind: "md", sizeBytes: 6 },
      ],
    },
    { text: "none" },
  ]);
});

// fails if: a message of files only is refused, or one with neither text nor files is written
it("a message of files only is written with empty text; one with neither is refused", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const roomId = await roomOf(deps, auth);
  const sent = await attach(deps, auth, roomId);

  const filesOnly = await postMessage(deps, auth, {
    roomId,
    eventId: nextEventId(),
    text: " ",
    attachments: [sent.id],
  });
  const nothing = await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: " ", attachments: [] });
  const bare = await postMessage(deps, auth, { roomId, eventId: nextEventId(), text: " " });

  expect(filesOnly.ok && filesOnly.value.event.payload).toEqual({
    text: "",
    attachments: [{ id: sent.id, name: "Plan.md", kind: "md", sizeBytes: 6 }],
  });
  expect([nothing, bare]).toEqual([
    { ok: false, error: { code: "message_text_required" } },
    { ok: false, error: { code: "message_text_required" } },
  ]);
});
