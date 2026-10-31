import {
  AttachmentResponse,
  fromPublicId,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  RoomEvent,
  RoomListResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { joinWorkspace, makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #709: a file sent with a message of a Room, through the routes the composer calls.

// Before any upload: the count of uploads is bound to the provider of its first use.
const uploadsCounted = recordMetricsInMemory();

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cy = { subject: "google-cy", email: "cy@acme.test", name: "Cy" };

let counter = 0;
const nextEventId = () => {
  counter += 1;
  return `0199e5c2-7f3a-7b4c-8d61-${counter.toString().padStart(12, "0")}`;
};

async function generalOf(app: App, deps: TestDeps, account: typeof ada, name: string) {
  const session = await signIn(deps, "google", account);
  const created = await app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const workspace = await expectJson(created, 201, WorkspaceResponse);
  const rooms = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  return { session, roomId: rooms.rooms[0]?.id ?? "", workspaceId: workspace.id };
}

const postJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const upload = (
  app: App,
  session: Headers,
  roomId: string,
  file: { name: string; body: Uint8Array<ArrayBuffer> | string },
) => {
  const form = new FormData();
  form.set("file", new Blob([file.body]), file.name);
  return app.request(`/rooms/${roomId}/attachments`, { method: "POST", headers: session, body: form });
};

// fails if: the file sent is not answered by name, type and size, does not go with the message, or does not open
it("a file sent to the Room goes with the message and opens from it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");

  const sent = await expectJson(
    await upload(app, session, roomId, { name: "Plan.md", body: "# Plan" }),
    201,
    AttachmentResponse,
  );
  const posted = await app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({ eventId: nextEventId(), text: "See the plan", attachments: [sent.id] }),
  });
  const message = await expectJson(posted, 201, RoomEvent);
  const opened = await app.request(`/rooms/${roomId}/attachments/${sent.id}`, { headers: session });

  expect({ name: sent.name, kind: sent.kind, sizeBytes: sent.sizeBytes }).toEqual({
    name: "Plan.md",
    kind: "md",
    sizeBytes: 6,
  });
  expect(message.type === "message.posted" && message.payload.attachments).toEqual([sent]);
  expect(opened.status).toBe(302);
  expect(opened.headers.get("location")).toBe(`http://blobs.test/attachments/${sent.id.slice("file_".length)}`);
});

// fails if: a file over the limit, or of a type an agent cannot read, is kept instead of refused with its reason
it("a file over 10 MB, or of another type, is refused with what to do", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");

  const big = await expectJson(
    await upload(app, session, roomId, { name: "Big.pdf", body: new Uint8Array(10 * 1024 * 1024 + 1) }),
    413,
    Problem,
  );
  const script = await expectJson(await upload(app, session, roomId, { name: "run.sh", body: "echo" }), 415, Problem);

  expect([big.code, big.title, big.detail]).toEqual([
    "payload_too_large",
    "The file is too large",
    "file: Send a file of at most 10 MB.",
  ]);
  expect([script.code, script.title, script.detail]).toEqual([
    "file_type_not_supported",
    "File type not supported",
    "file: Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.",
  ]);
});

// fails if: a person of another workspace sends to, or opens a file of, a Room they cannot see, or learns it exists
it("a person of another workspace gets not found, sending or opening", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await generalOf(app, deps, ada, "Acme");
  const globex = await generalOf(app, deps, linus, "Globex");
  const sent = await expectJson(
    await upload(app, acme.session, acme.roomId, { name: "Plan.md", body: "x" }),
    201,
    AttachmentResponse,
  );

  const sends = await upload(app, globex.session, acme.roomId, { name: "a.md", body: "x" });
  const opens = await app.request(`/rooms/${acme.roomId}/attachments/${sent.id}`, { headers: globex.session });
  const ownRoom = await app.request(`/rooms/${globex.roomId}/attachments/${sent.id}`, { headers: globex.session });

  expect([sends.status, opens.status, ownRoom.status]).toEqual([404, 404, 404]);
  expect((await expectJson(ownRoom, 404, Problem)).code).toBe("not_found");
});

// fails if: a message naming a file not sent to its Room is posted
it("a message naming a file of another Room is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await generalOf(app, deps, ada, "Acme");
  const globex = await generalOf(app, deps, linus, "Globex");
  const elsewhere = await expectJson(
    await upload(app, globex.session, globex.roomId, { name: "x.md", body: "x" }),
    201,
    AttachmentResponse,
  );

  const posted = await app.request(`/rooms/${acme.roomId}/messages`, {
    method: "POST",
    headers: { ...Object.fromEntries(acme.session), "content-type": "application/json" },
    body: JSON.stringify({ eventId: nextEventId(), text: "hi", attachments: [elsewhere.id] }),
  });

  const refused = await expectJson(posted, 409, Problem);
  expect([refused.code, refused.title, refused.detail]).toEqual([
    "attachment_not_found",
    "Attachment not found",
    "A file of this message was not sent to this Room. Attach it again.",
  ]);
});

/** Ada's workspace with Bea, a member outside a new Room, and Cy, an Owner outside it; and that Room, archived or not. */
async function outsidersOf(app: App, deps: TestDeps) {
  const acme = await generalOf(app, deps, ada, "Acme");
  const workspaceId = fromPublicId("workspace", acme.workspaceId) ?? "";
  const member = await signIn(deps, "google", bea);
  await joinWorkspace(deps, member, workspaceId, "member");
  const owner = await signIn(deps, "google", cy);
  await joinWorkspace(deps, owner, workspaceId, "owner");
  const created = await expectJson(
    await postJson(app, acme.session, "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  return { acme, member, owner, roomId: created.id };
}

// fails if: someone who reads but may not write, or a member outside the Room, sends a file to it, or learns why wrongly
it("an Owner outside the Room is told to join, and a member outside it gets not found", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { acme, member, owner, roomId } = await outsidersOf(app, deps);
  const sent = await expectJson(
    await upload(app, acme.session, roomId, { name: "Plan.md", body: "x" }),
    201,
    AttachmentResponse,
  );

  const reader = await expectJson(await upload(app, owner, roomId, { name: "a.md", body: "x" }), 403, Problem);
  const stranger = await expectJson(await upload(app, member, roomId, { name: "a.md", body: "x" }), 404, Problem);
  const strangerOpens = await app.request(`/rooms/${roomId}/attachments/${sent.id}`, { headers: member });
  const readerOpens = await app.request(`/rooms/${roomId}/attachments/${sent.id}`, { headers: owner });

  expect([reader.code, reader.title, reader.detail]).toEqual([
    "forbidden",
    "Forbidden",
    "Join the Room to write in it.",
  ]);
  expect(stranger.code).toBe("not_found");
  expect([strangerOpens.status, readerOpens.status]).toEqual([404, 302]);
  expect(readerOpens.headers.get("cache-control")).toBe("no-store");
});

// fails if: a file is sent to an archived Room
it("a file sent to an archived Room is refused as archived", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { acme, roomId } = await outsidersOf(app, deps);
  await expectJson(
    await postJson(app, acme.session, `/rooms/${roomId}/archive`, { eventId: nextEventId() }),
    201,
    RoomEvent,
  );

  const refused = await expectJson(await upload(app, acme.session, roomId, { name: "a.md", body: "x" }), 409, Problem);

  expect(refused.code).toBe("room_archived");
});

// fails if: the limit is not 10 MB to the byte, or a body far past it is read before being refused
it("a file of exactly 10 MB is kept, and a body far past the limit is refused before it is read", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");

  const exact = await upload(app, session, roomId, { name: "Exact.pdf", body: new Uint8Array(10 * 1024 * 1024) });
  const far = await expectJson(
    await upload(app, session, roomId, { name: "Far.pdf", body: new Uint8Array(11 * 1024 * 1024) }),
    413,
    Problem,
  );

  expect(exact.status).toBe(201);
  expect([far.code, far.detail]).toEqual(["payload_too_large", "file: Send a file of at most 10 MB."]);
});

// fails if: a message with a mention and a file answers without either, or one without files gains an empty list
it("a message with a mention and a file answers both, and one without files has no attachments", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const sent = await expectJson(
    await upload(app, session, roomId, { name: "Plan.md", body: "x" }),
    201,
    AttachmentResponse,
  );
  const mention = { type: "user", id: me.user.id };

  const both = await expectJson(
    await postJson(app, session, `/rooms/${roomId}/messages`, {
      eventId: nextEventId(),
      text: "@Ada see",
      mentions: [mention],
      mentionSpans: [{ ...mention, start: 0, end: 4 }],
      attachments: [sent.id],
    }),
    201,
    RoomEvent,
  );
  const plain = await expectJson(
    await postJson(app, session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "plain" }),
    201,
    RoomEvent,
  );

  expect(both.payload).toEqual({
    text: "@Ada see",
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: 4 }],
    attachments: [sent],
  });
  expect(plain.payload).toEqual({ text: "plain" });
});

// fails if: a body past the limit is read to the end before it is refused, which a form without a file shows: read
// whole, it would be refused as invalid instead (#709 review)
it("a body past the limit is refused as too large before its form is read", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  const form = new FormData();
  form.set("note", new Blob([new Uint8Array(10 * 1024 * 1024 + 64 * 1024 + 1)]), "note.pdf");

  const refused = await expectJson(
    await app.request(`/rooms/${roomId}/attachments`, { method: "POST", headers: session, body: form }),
    413,
    Problem,
  );

  expect([refused.code, refused.detail]).toEqual(["payload_too_large", "file: Send a file of at most 10 MB."]);
});

// fails if: a name the Connectors cannot keep is sent to them, failing there, instead of refused with what to do
// (#709 review)
it("a file named past 255 characters is refused, and one of 255 is kept", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  const named = (length: number) => `${"a".repeat(length - 3)}.md`;

  const kept = await upload(app, session, roomId, { name: named(255), body: "# Plan" });
  const refused = await expectJson(
    await upload(app, session, roomId, { name: named(256), body: "# Plan" }),
    400,
    Problem,
  );

  expect(kept.status).toBe(201);
  expect([refused.code, refused.title, refused.detail]).toEqual([
    "validation_failed",
    "Invalid request",
    "file: Use a file name of at most 255 characters.",
  ]);
});

// fails if: an upload is not counted by its outcome, or its count carries anything else (ADR-0014)
it("each upload is counted by its outcome only", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  // The count adds up over the file's tests: what this one sends is what it adds.
  const counted = async () =>
    new Map(
      (await uploadsCounted("agora.room.attachment.upload.count"))
        .flatMap((metric) => metric.points)
        .map((point) => [JSON.stringify(point.attributes), point.value]),
    );
  const before = await counted();

  await upload(app, session, roomId, { name: "Plan.md", body: "# Plan" });
  await upload(app, session, roomId, { name: "run.sh", body: "echo" });
  await upload(app, session, roomId, { name: "Big.pdf", body: new Uint8Array(11 * 1024 * 1024) });

  const after = await counted();
  const added = ["accepted", "file_type_not_supported", "file_too_large"].map((outcome) => {
    const key = JSON.stringify({ "agora.room.attachment.upload.outcome": outcome });
    return Number(after.get(key) ?? 0) - Number(before.get(key) ?? 0);
  });
  expect(added).toEqual([1, 1, 1]);
});

// fails if: a message of files only is refused, or one with neither text nor files is accepted (#709)
it("a message of files only is posted, and one with neither text nor files is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { session, roomId } = await generalOf(app, deps, ada, "Acme");
  const sent = await expectJson(
    await upload(app, session, roomId, { name: "Plan.md", body: "x" }),
    201,
    AttachmentResponse,
  );

  const filesOnly = await expectJson(
    await postJson(app, session, `/rooms/${roomId}/messages`, {
      eventId: nextEventId(),
      text: "",
      attachments: [sent.id],
    }),
    201,
    RoomEvent,
  );
  const nothing = await expectJson(
    await postJson(app, session, `/rooms/${roomId}/messages`, { eventId: nextEventId(), text: "" }),
    400,
    Problem,
  );

  expect(filesOnly.payload).toEqual({ text: "", attachments: [sent] });
  expect(nothing.detail).toBe("text: Write a message before sending it.");
});
