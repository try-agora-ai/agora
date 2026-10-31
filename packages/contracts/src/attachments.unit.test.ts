import { expect, it } from "vitest";
import { AttachmentKind, StoredAttachmentRefs } from "./attachments.ts";
import { ConnectorsContract } from "./connectors.ts";
import { ProblemCode } from "./problem.ts";
import { AttachmentResponse, PostMessageBody, RoomAttachmentParam, RoomEvent, UploadAttachmentForm } from "./rooms.ts";

// #709: the shapes of the attachments of the Rooms' messages, between the web, the API and the Connectors.

const FILE = "file_0199e5c2-0000-7000-8000-0000000000f1";
const ROOM = "room_0199e5c2-0000-7000-8000-0000000000e1";
const eventId = "0199e5c2-0000-7000-8000-000000000001";
const fileIds = (n: number) => Array.from({ length: n }, (_, i) => `file_0199e5c2-0000-7000-8000-00000000000${i}`);

// fails if: a kind of the founder's list is refused, or one outside it accepted
it.each(["png", "jpg", "gif", "webp", "pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"])(
  "%s is a kind of attachment",
  (kind) => {
    expect(AttachmentKind.parse(kind)).toBe(kind);
  },
);
it.each(["jpeg", "sh", "exe", "zip", ""])("%j is not a kind of attachment", (kind) => {
  expect(AttachmentKind.safeParse(kind).success).toBe(false);
});

// fails if: a message names more than 5 files, or does not say why, or a file id without its prefix passes
it("a message names at most 5 files, by their ids", () => {
  const five = PostMessageBody.safeParse({ eventId, text: "hi", attachments: fileIds(5) });
  const six = PostMessageBody.safeParse({ eventId, text: "hi", attachments: fileIds(6) });
  const bare = PostMessageBody.safeParse({
    eventId,
    text: "hi",
    attachments: ["0199e5c2-0000-7000-8000-0000000000f1"],
  });

  expect(five.success && five.data.attachments).toEqual(fileIds(5));
  expect(six.success ? null : six.error.issues.map((issue) => issue.message)).toEqual([
    "Attach at most 5 files to a message.",
  ]);
  expect(bare.success).toBe(false);
  expect(PostMessageBody.parse({ eventId, text: "hi" })).not.toHaveProperty("attachments");
});

// fails if: the attachment answered, or a message with it, loses or adds a field
it("an attachment is its id, name, kind and size, also in a message", () => {
  const attachment = { id: FILE, name: "Plan.md", kind: "md", sizeBytes: 6 };
  const message = {
    seq: 1,
    eventId,
    type: "message.posted",
    author: { type: "user", id: "user_0199e5c2-0000-7000-8000-0000000000d1" },
    payload: { text: "See", attachments: [attachment] },
    createdAt: "2026-10-31T12:00:00.000Z",
  };

  expect(AttachmentResponse.parse(attachment)).toEqual(attachment);
  expect(AttachmentResponse.safeParse({ ...attachment, sizeBytes: -1 }).success).toBe(false);
  expect(AttachmentResponse.safeParse({ ...attachment, extra: 1 }).success).toBe(false);
  expect(RoomEvent.parse(message)).toEqual(message);
  expect(RoomAttachmentParam.parse({ roomId: ROOM, fileId: FILE })).toEqual({ roomId: ROOM, fileId: FILE });
  expect(RoomAttachmentParam.safeParse({ roomId: ROOM, fileId: ROOM }).success).toBe(false);
  expect(ProblemCode.parse("attachment_not_found")).toBe("attachment_not_found");
  expect(UploadAttachmentForm.safeParse({ file: new File(["x"], "a.md") }).success).toBe(true);
  expect(UploadAttachmentForm.safeParse({}).success).toBe(false);
});

const metadata = {
  workspace_id: "workspace_0199e5c2-0000-7000-8000-0000000000a1",
  room_id: ROOM,
  name: "Plan.md",
  kind: "md",
  uploaded_by: "user_0199e5c2-0000-7000-8000-0000000000d1",
};

// fails if: the Connectors accept an attachment they should not keep, or refuse one they should
it.each([
  { name: "an attachment", input: metadata, want: null },
  { name: "an empty name", input: { ...metadata, name: "" }, want: ["name"] },
  { name: "a name of 256 characters", input: { ...metadata, name: `${"a".repeat(253)}.md` }, want: ["name"] },
  { name: "a name of 255 characters", input: { ...metadata, name: `${"a".repeat(252)}.md` }, want: null },
  { name: "a kind outside the list", input: { ...metadata, kind: "sh" }, want: ["kind"] },
  { name: "a bare Room id", input: { ...metadata, room_id: ROOM.slice("room_".length) }, want: ["room_id"] },
  { name: "another field", input: { ...metadata, connection_id: "x" }, want: [""] },
])("the metadata of $name", ({ input, want }) => {
  const parsed = ConnectorsContract.AttachmentMetadata.safeParse(input);
  expect(parsed.success ? null : parsed.error.issues.map((issue) => issue.path.join("."))).toEqual(want);
});

// fails if: the list by ids takes more than 5 ids, ids of another kind, or a malformed list
it.each([
  [fileIds(1).join(","), true],
  [fileIds(5).join(","), true],
  [fileIds(6).join(","), false],
  [`${FILE},`, false],
  [`,${FILE}`, false],
  [ROOM, false],
  [`${FILE} `, false],
  [`x${FILE}`, false],
  ["", false],
])("the ids %j are a list of attachments: %s", (ids, valid) => {
  const query = { workspace_id: metadata.workspace_id, room_id: ROOM, file_ids: ids };
  expect(ConnectorsContract.AttachmentListQuery.safeParse(query).success).toBe(valid);
});

// fails if: a stored attachment or an address query loses a field, or accepts one of another kind
it("a stored attachment, its list and the query of its address keep their fields", () => {
  const stored = {
    file_id: FILE,
    name: "Plan.md",
    kind: "md",
    size_bytes: 6,
    uploaded_by: metadata.uploaded_by,
    created_at: "2026-10-31T12:00:00.000Z",
  };
  const query = { workspace_id: metadata.workspace_id, room_id: ROOM };

  expect(ConnectorsContract.AttachmentListResponse.parse({ attachments: [stored] })).toEqual({ attachments: [stored] });
  expect(ConnectorsContract.StoredAttachment.safeParse({ ...stored, size_bytes: 1.5 }).success).toBe(false);
  expect(ConnectorsContract.AttachmentUrlQuery.parse(query)).toEqual(query);
  expect(ConnectorsContract.AttachmentUrlQuery.safeParse({ workspace_id: metadata.workspace_id }).success).toBe(false);
});

// fails if: the files of a message are read from the log with a field missing, extra, or of the wrong kind
it("the files of a message read from the log keep their bare id, name, kind and size, and nothing else", () => {
  const stored = [{ id: "0199e5c2-0000-7000-8000-0000000000f1", name: "Plan.md", kind: "md", sizeBytes: 6 }];

  expect(StoredAttachmentRefs.parse(stored)).toEqual(stored);
  expect(StoredAttachmentRefs.safeParse([{ ...stored[0], kind: "sh" }]).success).toBe(false);
  expect(StoredAttachmentRefs.safeParse([{ ...stored[0], sizeBytes: -1 }]).success).toBe(false);
  expect(StoredAttachmentRefs.safeParse([{ ...stored[0], sizeBytes: 1.5 }]).success).toBe(false);
  expect(StoredAttachmentRefs.safeParse([{ ...stored[0], url: "x" }]).success).toBe(false);
  expect(StoredAttachmentRefs.safeParse({ ...stored[0] }).success).toBe(false);
});

// fails if: a message of files only is refused, or one with neither text nor files is accepted (#709, founder's decision)
it("a message may have no text when it has files, and needs text when it has none", () => {
  const filesOnly = PostMessageBody.safeParse({ eventId, text: "  ", attachments: fileIds(1) });
  const nothing = PostMessageBody.safeParse({ eventId, text: "  " });
  const noFiles = PostMessageBody.safeParse({ eventId, text: "", attachments: [] });

  expect(filesOnly.success && filesOnly.data.text).toBe("");
  expect(
    nothing.success ? null : nothing.error.issues.map((issue) => [issue.code, issue.path.join("."), issue.message]),
  ).toEqual([["custom", "text", "Write a message before sending it."]]);
  const long = PostMessageBody.safeParse({ eventId, text: "a".repeat(20_001), attachments: fileIds(1) });
  expect(long.success ? null : long.error.issues.map((issue) => issue.message)).toEqual([
    "Use at most 20,000 characters in a message.",
  ]);
  expect(noFiles.success).toBe(false);
});

// fails if: what a run reads of an attachment takes a shape outside the three it may have (#709 c2b)
it.each([
  [{ kind: "text", text: "# Plan", cut: false }, true],
  [{ kind: "image", media_type: "image/png", data: "iVBORw==" }, true],
  [{ kind: "image", media_type: "image/jpeg", data: "iVBORw==" }, true],
  [{ kind: "image", media_type: "image/gif", data: "iVBORw==" }, true],
  [{ kind: "image", media_type: "image/webp", data: "iVBORw==" }, true],
  [{ kind: "image", media_type: "image/svg+xml", data: "iVBORw==" }, false],
  [{ kind: "image", media_type: "image/png", data: "not base64!" }, false],
  [{ kind: "unreadable", reason: "unsupported_type" }, true],
  [{ kind: "unreadable", reason: "not_text" }, true],
  [{ kind: "unreadable", reason: "no_extractable_text" }, true],
  [{ kind: "unreadable", reason: "file_unreadable" }, true],
  [{ kind: "image", text: "x", cut: false }, false],
  [{ kind: "text", reason: "not_text" }, false],
  [{ kind: "unreadable", reason: "unavailable" }, false],
  [{ kind: "text", text: "x", cut: false, name: "x" }, false],
])("%j is a content of an attachment: %s", (content, valid) => {
  expect(ConnectorsContract.AttachmentContentResponse.safeParse(content).success).toBe(valid);
});
