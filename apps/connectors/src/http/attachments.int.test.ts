import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { createJsonLogger } from "@agora/domain/logger";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { z } from "zod";
import { closeDb, type Db } from "../db/db.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { createApp } from "./app.ts";

// #709: the API hands the Connectors a file sent with a message of a Room; they keep it as it was sent, out of the
// Core, and hand out a temporary address to download it to whoever the API let through.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const roomA = "0199e5c2-0000-7000-8000-0000000000e1";
const roomB = "0199e5c2-0000-7000-8000-0000000000e2";
const ana = "0199e5c2-0000-7000-8000-0000000000d1";

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(() => {
  db = testDb();
  return () => closeDb(db);
});
afterAll(() => removeTestBucket(bucket));

function appWith(logger?: ReturnType<typeof createJsonLogger>) {
  const launcher = new FakeUpsertLauncher();
  // The Core is never reached: an attachment does not go to it.
  const deps = testDeps({ db, bucket, coreUrl: "http://127.0.0.1:9", launcher });
  return { app: createApp(logger ? { ...deps, logger } : deps, { apiToken: API_TOKEN }), launcher, deps };
}

function upload(
  file: { name: string; kind: z.infer<typeof ConnectorsContract.AttachmentMetadata>["kind"]; body: string },
  options: { workspaceId?: string; roomId?: string; headers?: Record<string, string> } = {},
) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      workspace_id: toPublicId("workspace", options.workspaceId ?? workspaceA),
      room_id: toPublicId("room", options.roomId ?? roomA),
      name: file.name,
      kind: file.kind,
      uploaded_by: toPublicId("user", ana),
    }),
  );
  form.set("file", new Blob([file.body]), "upload");
  return { method: "POST", headers: options.headers ?? auth, body: form };
}

const sendAttachment = async (app: ReturnType<typeof appWith>["app"], name: string, options = {}) =>
  ConnectorsContract.StoredAttachment.parse(
    await (await app.request("/v1/attachments", upload({ name, kind: "md", body: `# ${name}` }, options))).json(),
  );

const listOf = (workspaceId: string, roomId: string, fileIds: string[]) =>
  `/v1/attachments?workspace_id=${toPublicId("workspace", workspaceId)}&room_id=${toPublicId("room", roomId)}&file_ids=${fileIds.join(",")}`;

const urlOf = (fileId: string, workspaceId: string, roomId: string) =>
  `/v1/attachments/${fileId}/url?workspace_id=${toPublicId("workspace", workspaceId)}&room_id=${toPublicId("room", roomId)}`;

// fails if: an attachment is not kept as it was sent, goes to the Core's queue, or is described wrong
it("an attachment is kept as it was sent, out of the Core's queue", async () => {
  const { app, launcher, deps } = appWith();

  const sent = await app.request("/v1/attachments", upload({ name: "Plan.md", kind: "md", body: "# Plan\nFriday." }));
  expect(sent.status).toBe(201);
  const stored = ConnectorsContract.StoredAttachment.parse(await sent.json());

  expect({ name: stored.name, kind: stored.kind, size: stored.size_bytes, by: stored.uploaded_by }).toEqual({
    name: "Plan.md",
    kind: "md",
    size: 14,
    by: toPublicId("user", ana),
  });
  const fileId = stored.file_id.slice("file_".length);
  expect(await deps.blobs.get(`attachments/${workspaceA}/${fileId}`)).toBe("# Plan\nFriday.");
  expect(launcher.launched).toEqual([]);
});

// fails if: a list by ids gives an attachment of another Room or of another workspace
it("a list by ids gives only the attachments of that Room of that workspace", async () => {
  const { app } = appWith();
  const plan = await sendAttachment(app, "Plan.md");
  const notes = await sendAttachment(app, "Notes.md");
  const otherRoom = await sendAttachment(app, "Room.md", { roomId: roomB });
  const otherWorkspace = await sendAttachment(app, "Other.md", { workspaceId: workspaceB });

  const listed = ConnectorsContract.AttachmentListResponse.parse(
    await (
      await app.request(
        listOf(workspaceA, roomA, [plan.file_id, notes.file_id, otherRoom.file_id, otherWorkspace.file_id]),
        { headers: auth },
      )
    ).json(),
  );

  expect(listed.attachments.map((attachment) => attachment.name).sort()).toEqual(["Notes.md", "Plan.md"]);
});

// fails if: the address does not download the attachment, or is handed out for another Room or workspace
it("an attachment's temporary address downloads it, and only for its Room of its workspace", async () => {
  const { app } = appWith();
  const stored = await sendAttachment(app, "Plan.md");

  const answered = await app.request(urlOf(stored.file_id, workspaceA, roomA), { headers: auth });
  expect(answered.status).toBe(200);
  const { url } = ConnectorsContract.FileUrlResponse.parse(await answered.json());
  const downloaded = await fetch(url);
  expect({ status: downloaded.status, body: await downloaded.text() }).toEqual({ status: 200, body: "# Plan.md" });
  expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("300");

  const otherRoom = await app.request(urlOf(stored.file_id, workspaceA, roomB), { headers: auth });
  const otherWorkspace = await app.request(urlOf(stored.file_id, workspaceB, roomA), { headers: auth });
  const nobody = await app.request(urlOf("file_0199e5c2-0000-7000-8000-0000000000f9", workspaceA, roomA), {
    headers: auth,
  });
  expect([otherRoom.status, otherWorkspace.status, nobody.status]).toEqual([404, 404, 404]);
});

// fails if: metadata outside the contract is kept, or the routes answer a caller without the API's token
it("an attachment outside the contract, or sent without the token, is refused", async () => {
  const { app } = appWith();
  const badKind = upload({ name: "run.sh", kind: "md", body: "x" });
  badKind.body.set("metadata", String(badKind.body.get("metadata")).replace('"md"', '"sh"'));

  const refused = await app.request("/v1/attachments", badKind);
  const anonymous = await app.request(
    "/v1/attachments",
    upload({ name: "a.md", kind: "md", body: "x" }, { headers: {} }),
  );

  expect([refused.status, anonymous.status]).toEqual([400, 401]);
  expect((await app.request(listOf(workspaceA, roomA, ["file_0199e5c2-0000-7000-8000-0000000000f9"]))).status).toBe(
    401,
  );
});

// fails if: the name of an attachment reaches the logs
it("the name of an attachment does not reach the logs", async () => {
  const lines: string[] = [];
  const { app } = appWith(createJsonLogger({ level: "debug", write: (line) => lines.push(line) }));
  const canary = "zqcanaryxv";

  const stored = await sendAttachment(app, `${canary}.md`);
  await app.request(urlOf(stored.file_id, workspaceA, roomA), { headers: auth });

  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter((line) => line.includes(canary))).toEqual([]);
});

// fails if: an attachment is downloaded with a content type other than its kind's, so the browser shows it wrong
it.each([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
  ["csv", "text/csv; charset=utf-8"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
] as const)("a %s attachment downloads as %s", async (kind, contentType) => {
  const { app } = appWith();
  const stored = ConnectorsContract.StoredAttachment.parse(
    await (await app.request("/v1/attachments", upload({ name: `a.${kind}`, kind, body: "x" }))).json(),
  );

  const before = Date.now();
  const { url, expires_at } = ConnectorsContract.FileUrlResponse.parse(
    await (await app.request(urlOf(stored.file_id, workspaceA, roomA), { headers: auth })).json(),
  );

  expect((await fetch(url)).headers.get("content-type")).toBe(contentType);
  expect(Date.parse(expires_at) - before).toBeGreaterThanOrEqual(299_000);
  expect(Date.parse(expires_at) - before).toBeLessThanOrEqual(301_000);
});

// fails if: metadata with an id of the wrong kind, or a request without the file, is kept
it.each([
  ["a bare workspace id", { workspace_id: workspaceA }],
  ["a Room id of another kind", { room_id: toPublicId("user", ana) }],
  ["a sender id of another kind", { uploaded_by: toPublicId("room", roomA) }],
  ["metadata that is not JSON", "not json"],
])("an attachment with %s is refused", async (_case, change) => {
  const { app } = appWith();
  const request = upload({ name: "a.md", kind: "md", body: "x" });
  const sent = JSON.parse(String(request.body.get("metadata")));
  request.body.set("metadata", typeof change === "string" ? change : JSON.stringify({ ...sent, ...change }));

  const answered = await app.request("/v1/attachments", request);

  expect({ status: answered.status, body: await answered.json() }).toMatchObject({
    status: 400,
    body: { code: "invalid_request", title: "Invalid attachment" },
  });
});

// fails if: a body that is not a form breaks the route instead of being refused
it("a body that is not a form is refused", async () => {
  const { app } = appWith();
  const answered = await app.request("/v1/attachments", {
    method: "POST",
    headers: { ...auth, "content-type": "multipart/form-data; boundary=x" },
    body: "not a form",
  });

  expect({ status: answered.status, body: await answered.json() }).toMatchObject({
    status: 400,
    body: { code: "invalid_request", title: "Invalid attachment" },
  });
});

// fails if: a request without the file part is kept
it("an attachment without its file is refused", async () => {
  const { app } = appWith();
  const request = upload({ name: "a.md", kind: "md", body: "x" });
  request.body.delete("file");
  request.body.set("file", "not a file");

  expect((await app.request("/v1/attachments", request)).status).toBe(400);
});

// fails if: a list or an address is answered for a query outside the contract
it.each([
  `/v1/attachments?workspace_id=${toPublicId("workspace", workspaceA)}&room_id=${toPublicId("room", roomA)}`,
  `/v1/attachments?workspace_id=${toPublicId("workspace", workspaceA)}&file_ids=file_0199e5c2-0000-7000-8000-0000000000f9`,
  `/v1/attachments?workspace_id=${workspaceA}&room_id=${toPublicId("room", roomA)}&file_ids=file_0199e5c2-0000-7000-8000-0000000000f9`,
  `/v1/attachments/file_0199e5c2-0000-7000-8000-0000000000f9/url?workspace_id=${toPublicId("workspace", workspaceA)}`,
  `/v1/attachments/file_0199e5c2-0000-7000-8000-0000000000f9/url?room_id=${toPublicId("room", roomA)}`,
])("%s is refused as invalid", async (path) => {
  const { app } = appWith();

  const answered = await app.request(path, { headers: auth });

  expect({ status: answered.status, body: await answered.json() }).toMatchObject({
    status: 400,
    body: { code: "invalid_request", title: "Invalid query" },
  });
});

// fails if: an address is answered for an id that is not an attachment's
it("an address for an id of another kind is not found", async () => {
  const { app } = appWith();
  const answered = await app.request(urlOf(toPublicId("room", roomA), workspaceA, roomA), { headers: auth });

  expect({ status: answered.status, body: await answered.json() }).toMatchObject({
    status: 404,
    body: { code: "not_found", title: "Not found" },
  });
});

// fails if: the address lets the storage show the attachment in place, or names the download otherwise than it was sent,
// escaped as RFC 5987 asks (#709 review)
it.each([
  ["Plan.md", "attachment; filename*=UTF-8''Plan.md"],
  ["Relatório (v2)'s *final*.md", "attachment; filename*=UTF-8''Relat%C3%B3rio%20%28v2%29%27s%20%2Afinal%2A.md"],
])("the address of %s downloads it as a file under its name", async (name, disposition) => {
  const { app } = appWith();
  const stored = await sendAttachment(app, name);

  const { url } = ConnectorsContract.FileUrlResponse.parse(
    await (await app.request(urlOf(stored.file_id, workspaceA, roomA), { headers: auth })).json(),
  );
  const downloaded = await fetch(url);

  const signed = new URL(url).searchParams;
  expect([signed.get("response-content-disposition"), signed.get("response-content-type")]).toEqual([
    disposition,
    "text/markdown; charset=utf-8",
  ]);
  expect([downloaded.status, downloaded.headers.get("content-disposition")]).toEqual([200, disposition]);
});

const TEN_MB = 10 * 1024 * 1024;

// fails if: an attachment of 10 MB is refused, or a body past 10 MB and its form's room is read whole instead of
// refused at once, as the API's own limit would (#709 review)
it.each([
  ["a file of 10 MB is kept", TEN_MB, "md", 201, [undefined, undefined]],
  [
    "a body past the limit is refused before it is read",
    TEN_MB + 64 * 1024 + 1,
    "sh",
    413,
    ["payload_too_large", "Attachment too large"],
  ],
] as const)("%s", async (_case, bytes, kind, status, problem) => {
  const { app } = appWith();
  const request = upload({ name: "big.md", kind: "md", body: "x".repeat(bytes) });
  request.body.set("metadata", String(request.body.get("metadata")).replace('"md"', `"${kind}"`));

  const answered = await app.request("/v1/attachments", request);

  const body = JSON.parse(await answered.text());
  expect([answered.status, [body.code, body.title]]).toEqual([status, problem]);
});
