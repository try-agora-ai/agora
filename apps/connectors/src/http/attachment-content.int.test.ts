import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { createJsonLogger } from "@agora/domain/logger";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { z } from "zod";
import { insertAttachment } from "../attachments/attachments.repo.ts";
import { closeDb, type Db } from "../db/db.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { createApp } from "./app.ts";

// #709 (c2b): what an agent's run reads of an attachment of the message that called it: its text, the image itself,
// or why it cannot be read. Asked at the time of the run, for the attachment's Room of its workspace only.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const roomA = "0199e5c2-0000-7000-8000-0000000000e1";
const roomB = "0199e5c2-0000-7000-8000-0000000000e2";
const ana = "0199e5c2-0000-7000-8000-0000000000d1";

type Kind = z.infer<typeof ConnectorsContract.AttachmentMetadata>["kind"];

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
beforeAll(async () => {
  bucket = await testBucket();
  core = await new FakeCore({ token: CORE_TOKEN }).start();
});
beforeEach(() => {
  db = testDb();
  return () => closeDb(db);
});
afterAll(async () => {
  await core.close();
  await removeTestBucket(bucket);
});

function appWith(logger?: ReturnType<typeof createJsonLogger>) {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher: new FakeUpsertLauncher() });
  return createApp(logger ? { ...deps, logger } : deps, { apiToken: API_TOKEN });
}

async function attach(
  app: ReturnType<typeof appWith>,
  name: string,
  kind: Kind,
  body: string | Uint8Array<ArrayBuffer>,
) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceA),
      room_id: toPublicId("room", roomA),
      name,
      kind,
      uploaded_by: toPublicId("user", ana),
    }),
  );
  form.set("file", new Blob([body]), "upload");
  const sent = await app.request("/v1/attachments", { method: "POST", headers: auth, body: form });
  return ConnectorsContract.StoredAttachment.parse(await sent.json()).file_id;
}

const contentOf = (fileId: string, workspaceId = workspaceA, roomId = roomA) =>
  `/v1/attachments/${fileId}/content?workspace_id=${toPublicId("workspace", workspaceId)}&room_id=${toPublicId("room", roomId)}`;

async function read(app: ReturnType<typeof appWith>, path: string) {
  const answered = await app.request(path, { headers: auth });
  return { status: answered.status, body: await answered.json() };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

// fails if: a text attachment is not read as its text, or is read from another Room or workspace
it("a text attachment is read as its text, only for its Room of its workspace", async () => {
  const app = appWith();
  const fileId = await attach(app, "Plan.md", "md", "# Plan\nFriday.");

  expect(await read(app, contentOf(fileId))).toEqual({
    status: 200,
    body: { kind: "text", text: "# Plan\nFriday.", cut: false },
  });
  expect(await read(app, contentOf(fileId, workspaceA, roomB))).toMatchObject({
    status: 404,
    body: { code: "not_found", title: "Not found" },
  });
  expect((await read(app, contentOf(fileId, workspaceB, roomA))).status).toBe(404);
  expect((await app.request(contentOf(fileId))).status).toBe(401);
});

// fails if: a PDF is not read by the Core's extraction, its sections are lost, or one without text reads as text
it("a PDF is read through the Core's extraction, its sections one after another", async () => {
  const app = appWith();
  const fileId = await attach(app, "Deck.pdf", "pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46]));
  core.willExtract({
    sections: [
      { level: 1, prefix: "Goals", content: "Ship it." },
      { level: 2, content: "On Friday." },
    ],
    truncated: true,
    text_bytes: 22,
    rows: null,
  });
  core.willExtract({ status: 422, code: "no_extractable_text" });

  expect(await read(app, contentOf(fileId))).toEqual({
    status: 200,
    body: { kind: "text", text: "Goals\nShip it.\n\nOn Friday.", cut: true },
  });
  expect(await read(app, contentOf(fileId))).toEqual({
    status: 200,
    body: { kind: "unreadable", reason: "no_extractable_text" },
  });
});

// fails if: an image is not handed over as itself, with its media type
it.each([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
] as const)("a %s image is handed over as %s, as it was sent", async (kind, mediaType) => {
  const app = appWith();
  const fileId = await attach(app, `Board.${kind}`, kind, PNG);

  expect(await read(app, contentOf(fileId))).toEqual({
    status: 200,
    body: { kind: "image", media_type: mediaType, data: Buffer.from(PNG).toString("base64") },
  });
});

// fails if: a spreadsheet, which the Core does not extract, or text that is not UTF-8, is read as text
it.each([
  ["Model.xlsx", "xlsx", "x", "unsupported_type"],
  ["Notes.txt", "txt", new Uint8Array([0xff, 0xfe, 0x00]), "not_text"],
] as const)("%s cannot be read: %s", async (name, kind, body, reason) => {
  const app = appWith();
  const fileId = await attach(app, name, kind, typeof body === "string" ? body : new Uint8Array(body));

  expect(await read(app, contentOf(fileId))).toEqual({ status: 200, body: { kind: "unreadable", reason } });
});

// fails if: the Core down reads as an attachment without text, instead of a failure to try again
it("the Core down is a 503, to try again", async () => {
  const app = appWith();
  const fileId = await attach(app, "Deck.pdf", "pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46]));
  core.failNext(1);

  expect(await read(app, contentOf(fileId))).toMatchObject({
    status: 503,
    body: { code: "unavailable", title: "The Core is unavailable" },
  });
});

// fails if: the text, or the name, of an attachment reaches the logs
it("neither the text nor the name of an attachment read reaches the logs", async () => {
  const lines: string[] = [];
  const app = appWith(createJsonLogger({ level: "debug", write: (line) => lines.push(line) }));
  const canary = "zqcanaryxv";
  const fileId = await attach(app, `${canary}.md`, "md", `${canary} text`);

  await read(app, contentOf(fileId));

  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter((line) => line.includes(canary))).toEqual([]);
});

// fails if: a query outside the contract is answered
it("a query without its Room is refused", async () => {
  const app = appWith();
  const path = `/v1/attachments/file_0199e5c2-0000-7000-8000-0000000000f9/content?workspace_id=${toPublicId("workspace", workspaceA)}`;

  expect(await read(app, path)).toMatchObject({
    status: 400,
    body: { code: "invalid_request", title: "Invalid query" },
  });
});

// fails if: a CSV, a Word or a PowerPoint document is not read through the Core's extraction
it.each([
  ["Sales.csv", "csv"],
  ["Brief.docx", "docx"],
  ["Deck.pptx", "pptx"],
] as const)("%s is read as text through the Core", async (name, kind) => {
  const app = appWith();
  const fileId = await attach(app, name, kind, "PK");
  core.willExtract({ sections: [{ level: 1, content: `${kind} text` }], truncated: false, text_bytes: 9, rows: null });

  expect(await read(app, contentOf(fileId))).toEqual({
    status: 200,
    body: { kind: "text", text: `${kind} text`, cut: false },
  });
});

// fails if: an attachment whose object was lost fails the run instead of reading as not readable
it("an attachment whose object is lost cannot be read", async () => {
  const app = appWith();
  const id = "0199e5c2-0000-7000-8000-0000000000f7";
  await insertAttachment(db, {
    id,
    workspaceId: workspaceA,
    roomId: roomA,
    name: "Lost.md",
    kind: "md",
    sizeBytes: 1,
    blobKey: `attachments/${workspaceA}/${id}`,
    uploadedBy: ana,
    createdAt: new Date("2026-10-31T12:00:00.000Z"),
  });

  expect(await read(app, contentOf(`file_${id}`))).toEqual({
    status: 200,
    body: { kind: "unreadable", reason: "file_unreadable" },
  });
});
