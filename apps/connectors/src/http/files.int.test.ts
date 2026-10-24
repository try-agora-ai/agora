import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { createJsonLogger } from "@agora/domain/logger";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { z } from "zod";
import { closeDb, type Db } from "../db/db.ts";
import { insertFile } from "../files/files.repo.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { sendUpsert } from "../upserts/upserts.ts";
import { createApp } from "./app.ts";

// #246: the API hands a file sent to the Library to the Connectors, which store it, record it and queue its upsert.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const connectionId = "connection_0199e5c2-0000-7000-8000-0000000000c1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";
const ana = "0199e5c2-0000-7000-8000-0000000000d1";
const bruno = "0199e5c2-0000-7000-8000-0000000000d2";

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

function appWith(options: { coreUrl?: string } = {}) {
  const launcher = new FakeUpsertLauncher();
  // Unless a test gives a fake Core, it is never reached: the routes stop at the queue's door.
  const deps = testDeps({ db, bucket, coreUrl: options.coreUrl ?? "http://127.0.0.1:9", launcher });
  return { app: createApp(deps, { apiToken: API_TOKEN }), launcher, deps };
}

function upload(
  file: { name: string; kind: z.infer<typeof ConnectorsContract.FileKind>; body: string | Uint8Array<ArrayBuffer> },
  options: { workspaceId?: string; uploadedBy?: string; headers?: Record<string, string> } = {},
) {
  const form = new FormData();
  const metadata = {
    workspace_id: toPublicId("workspace", options.workspaceId ?? workspaceA),
    connection_id: connectionId,
    data_source_id: dataSourceId,
    name: file.name,
    kind: file.kind,
    uploaded_by: toPublicId("user", options.uploadedBy ?? ana),
  };
  form.set("metadata", JSON.stringify(metadata));
  form.set("file", new Blob([file.body]), "upload");
  return { method: "POST", headers: options.headers ?? auth, body: form };
}

const listOf = (workspaceId: string) =>
  `/v1/files?workspace_id=${toPublicId("workspace", workspaceId)}&connection_id=${connectionId}`;

// fails if: the file is not stored, not queued, or not listed with its state; or another workspace lists it
it("a file sent is stored, put on the queue and listed as queued, in its workspace only", async () => {
  const { app, launcher, deps } = appWith();

  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "# Plan\nFriday." }));
  expect(sent.status).toBe(202);
  const stored = ConnectorsContract.StoredFile.parse(await sent.json());
  const listed = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceA), { headers: auth })).json(),
  );
  const other = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceB), { headers: auth })).json(),
  );

  expect({ name: stored.name, kind: stored.kind, size: stored.size_bytes, status: stored.status }).toEqual({
    name: "Plan.md",
    kind: "md",
    size: 14,
    status: "queued",
  });
  expect(launcher.launched.map((input) => input.workspaceId)).toEqual([workspaceA]);
  const fileId = stored.file_id.slice("file_".length);
  expect(await deps.blobs.get(`files/${workspaceA}/${fileId}`)).toBe("# Plan\nFriday.");
  expect(listed.files.map((file) => [file.file_id, file.status])).toEqual([[stored.file_id, "queued"]]);
  expect(other.files).toEqual([]);
});

// fails if: who sent a file is not kept, is listed with another file, or a list by ids gives a file of another
// workspace (#298)
it("each file keeps who sent it, and a list by ids gives only those files of the workspace", async () => {
  const { app } = appWith();
  const sent = async (name: string, options: { workspaceId?: string; uploadedBy?: string }) =>
    ConnectorsContract.StoredFile.parse(
      await (await app.request("/v1/files", upload({ name, kind: "md", body: "# x" }, options))).json(),
    );
  const plan = await sent("Plan.md", { uploadedBy: ana });
  const notes = await sent("Notes.md", { uploadedBy: bruno });
  const elsewhere = await sent("Other.md", { workspaceId: workspaceB, uploadedBy: bruno });

  const listed = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceA), { headers: auth })).json(),
  );
  const byIds = ConnectorsContract.FileListResponse.parse(
    await (
      await app.request(`${listOf(workspaceA)}&file_ids=${plan.file_id},${elsewhere.file_id}`, { headers: auth })
    ).json(),
  );

  expect(listed.files.map((file) => [file.name, file.uploaded_by])).toEqual([
    ["Notes.md", toPublicId("user", bruno)],
    ["Plan.md", toPublicId("user", ana)],
  ]);
  expect(notes.uploaded_by).toBe(toPublicId("user", bruno));
  expect(byIds.files.map((file) => file.name)).toEqual(["Plan.md"]);
});

// fails if: a file that is not UTF-8 text, or metadata outside the contract, reaches the queue
it.each([
  ["bytes that are not UTF-8", { name: "notes.txt", kind: "txt" as const, body: new Uint8Array([0xff, 0xfe, 0x00]) }],
  ["a name of 256 characters", { name: `${"a".repeat(252)}.txt`, kind: "txt" as const, body: "text" }],
])("a file with %s is refused, and nothing is queued", async (_case, file) => {
  const { app, launcher } = appWith();

  const sent = await app.request("/v1/files", upload(file));
  expect({ status: sent.status, body: await sent.json() }).toMatchObject({
    status: 400,
    body: { code: "invalid_request" },
  });
  const listed = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceA), { headers: auth })).json(),
  );

  expect(launcher.launched).toEqual([]);
  expect(listed.files).toEqual([]);
});

// fails if: the file routes answer a caller without the API's token
it("the file routes refuse a caller without the token, and nothing is queued", async () => {
  const { app, launcher } = appWith();

  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "x" }, { headers: {} }));
  const listed = await app.request(listOf(workspaceA));

  expect([sent.status, listed.status]).toEqual([401, 401]);
  expect(launcher.launched).toEqual([]);
});

// fails if: the text sent to the Core is not cut at the ceiling of ~2 MB (epic #2, D2), so a text under the API's 50 MB
// that JSON escapes grows past the Core's 64 MiB body, and the file ends failed instead of cut; or the cut splits a
// character
it.each([
  ["quotes", '"', 35_651_584, 2_000_000],
  ["backslashes", "\\", 35_651_584, 2_000_000],
  ["control characters", "\u0001", 35_651_584, 2_000_000],
  ["euro signs, of three bytes each", "€", 35_651_583, 1_999_998],
])(
  "a TXT of 34 MiB of %s reaches the Core cut at 2 MB, and is listed as truncated",
  async (_case, character, size, kept) => {
    const core = await new FakeCore({ token: CORE_TOKEN }).start();
    try {
      const { app, launcher, deps } = appWith({ coreUrl: core.url });

      const body = character.repeat(Math.floor((34 * 1024 * 1024) / Buffer.byteLength(character)));
      const sent = await app.request("/v1/files", upload({ name: "escaped.txt", kind: "txt", body }));
      expect(sent.status).toBe(202);
      const [launched] = launcher.launched;
      if (launched === undefined) throw new Error("the file was not put on the queue");
      const result = await sendUpsert(deps, { workspaceId: workspaceA, upsertId: launched.upsertId, attempt: 1 });
      const listed = ConnectorsContract.FileListResponse.parse(
        await (await app.request(listOf(workspaceA), { headers: auth })).json(),
      );

      expect(result).toMatchObject({ ok: true, value: { status: "indexed", textBytes: kept } });
      expect(core.kept.map((document) => document.sections.map((section) => section.content))).toEqual([
        [character.repeat(kept / Buffer.byteLength(character))],
      ]);
      expect(listed.files.map((file) => [file.size_bytes, file.status, file.text_bytes])).toEqual([
        [size, "truncated", kept],
      ]);
    } finally {
      await core.close();
    }
  },
);

// fails if: a file of one workspace can point at the upsert of another (the foreign key leaves out the workspace)
it("a file cannot be recorded against the upsert of another workspace", async () => {
  const { app, launcher } = appWith();
  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "# Plan" }));
  expect(sent.status).toBe(202);
  const [launched] = launcher.launched;
  if (launched === undefined) throw new Error("the file was not put on the queue");

  const crossed = db.transaction((tx) =>
    insertFile(tx, {
      id: "0199e5c2-0000-7000-8000-0000000000f2",
      workspaceId: workspaceB,
      connectionId: connectionId.slice("connection_".length),
      dataSourceId: dataSourceId.slice("datasource_".length),
      name: "Plan.md",
      kind: "md",
      sizeBytes: 6,
      blobKey: `files/${workspaceB}/0199e5c2-0000-7000-8000-0000000000f2`,
      upsertId: launched.upsertId,
      textCut: false,
      createdAt: new Date(),
    }),
  );

  await expect(crossed).rejects.toMatchObject({ cause: { code: "23503" } });
});

const urlOf = (fileId: string, workspaceId: string) =>
  `/v1/files/${fileId}/url?workspace_id=${toPublicId("workspace", workspaceId)}`;

// fails if: the address handed out does not download the file as it was sent, outlives the minutes it is for, or is
// handed out to another workspace or for a file nobody sent (#250)
it("a file's temporary address downloads it as it was sent, and only its workspace gets one", async () => {
  const { app } = appWith();
  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "# Plan\nFriday." }));
  const stored = ConnectorsContract.StoredFile.parse(await sent.json());

  const answered = await app.request(urlOf(stored.file_id, workspaceA), { headers: auth });
  expect(answered.status).toBe(200);
  const { url, expires_at } = ConnectorsContract.FileUrlResponse.parse(await answered.json());
  const downloaded = await fetch(url);
  expect({ status: downloaded.status, body: await downloaded.text() }).toEqual({
    status: 200,
    body: "# Plan\nFriday.",
  });
  expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("300");
  expect(Date.parse(expires_at) - Date.now()).toBeLessThanOrEqual(300_000);

  const tampered = new URL(url);
  tampered.searchParams.set("X-Amz-Expires", "604800");
  expect((await fetch(tampered)).status).toBe(403);
  const other = await app.request(urlOf(stored.file_id, workspaceB), { headers: auth });
  const nobody = await app.request(urlOf("file_0199e5c2-0000-7000-8000-0000000000f9", workspaceA), { headers: auth });
  expect([other.status, nobody.status]).toEqual([404, 404]);
  expect((await app.request(urlOf(stored.file_id, workspaceA))).status).toBe(401);
});

// #249: a PDF, a DOCX, a PPTX or a CSV goes to the Core's extraction before the queue.

/** A file that starts like a PDF, so a mix-up with a text file would show. */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xe2, 0xff, 0x00, 0x01]);

const extracted = (sections: { level: number; prefix?: string; content?: string }[], truncated = false) => ({
  sections,
  truncated,
  text_bytes: sections.reduce(
    (sum, s) => sum + Buffer.byteLength(s.prefix ?? "") + Buffer.byteLength(s.content ?? ""),
    0,
  ),
  rows: null,
});

const listed = async (app: ReturnType<typeof appWith>["app"]) =>
  ConnectorsContract.FileListResponse.parse(await (await app.request(listOf(workspaceA), { headers: auth })).json())
    .files;

// fails if: a PDF is sent to the Core as text, its bytes change on the way, or the sections the Core extracted are not
// what goes on the queue
it("a PDF goes to the Core's extraction as it was sent, and its sections go on the queue", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  try {
    const sections = [{ level: 0, content: "The kiwi harvest moved to the Ostrava warehouse." }];
    core.willExtract(extracted(sections));
    const { app, launcher, deps } = appWith({ coreUrl: core.url });

    const sent = await app.request("/v1/files", upload({ name: "Plan.pdf", kind: "pdf", body: PDF_BYTES }));
    expect(sent.status).toBe(202);
    const [launched] = launcher.launched;
    if (launched === undefined) throw new Error("the file was not put on the queue");
    await sendUpsert(deps, { workspaceId: workspaceA, upsertId: launched.upsertId, attempt: 1 });

    expect(core.extracted.map(({ kind, bytes }) => [kind, [...bytes]])).toEqual([["pdf", [...PDF_BYTES]]]);
    expect(core.kept.map((document) => [document.title, document.kind, document.sections])).toEqual([
      ["Plan.pdf", "file", sections],
    ]);
    expect((await listed(app)).map((file) => [file.name, file.kind, file.size_bytes, file.status])).toEqual([
      ["Plan.pdf", "pdf", 13, "indexed"],
    ]);
  } finally {
    await core.close();
  }
});

// fails if: a table the Core cut at the limit of rows is listed as indexed whole
it("a CSV the extraction cut at the limit of rows is listed as truncated once indexed", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  try {
    core.willExtract({
      ...extracted(
        [
          { level: 1, prefix: "n" },
          { level: 2, content: "n: 1" },
        ],
        true,
      ),
      rows: 1,
    });
    const { app, launcher, deps } = appWith({ coreUrl: core.url });

    const sent = await app.request("/v1/files", upload({ name: "big.csv", kind: "csv", body: "n\n1\n2\n" }));
    expect(sent.status).toBe(202);
    const [launched] = launcher.launched;
    if (launched === undefined) throw new Error("the file was not put on the queue");
    await sendUpsert(deps, { workspaceId: workspaceA, upsertId: launched.upsertId, attempt: 1 });

    expect(core.extracted.map(({ kind }) => kind)).toEqual(["csv"]);
    expect((await listed(app)).map((file) => [file.kind, file.status])).toEqual([["csv", "truncated"]]);
  } finally {
    await core.close();
  }
});

// fails if: a file without text, or a broken one, is put on the queue, is lost from the list, or fails without its
// reason
it.each([
  ["a PDF of scanned pages", "no_extractable_text"],
  ["a broken file", "file_unreadable"],
])("%s is listed as failed with its reason, and nothing is queued", async (_case, code) => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  try {
    core.willExtract({ status: 422, code });
    const { app, launcher } = appWith({ coreUrl: core.url });

    const sent = await app.request("/v1/files", upload({ name: "scan.pdf", kind: "pdf", body: PDF_BYTES }));
    const stored = ConnectorsContract.StoredFile.parse(await sent.json());

    expect([sent.status, stored.status, stored.failure_code]).toEqual([202, "failed", code]);
    expect(launcher.launched).toEqual([]);
    expect((await listed(app)).map((file) => [file.file_id, file.status, file.failure_code])).toEqual([
      [stored.file_id, "failed", code],
    ]);
  } finally {
    await core.close();
  }
});

// fails if: a file is recorded, or queued, while the Core could not read it, so the Owner never learns to send it again
it("a file the Core could not take is refused as unavailable, and nothing is recorded", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  try {
    core.willExtract({ status: 503, code: "internal" });
    const { app, launcher } = appWith({ coreUrl: core.url });

    const sent = await app.request("/v1/files", upload({ name: "Plan.docx", kind: "docx", body: PDF_BYTES }));

    expect({ status: sent.status, body: await sent.json() }).toMatchObject({
      status: 503,
      body: { code: "unavailable" },
    });
    expect(launcher.launched).toEqual([]);
    expect(await listed(app)).toEqual([]);
  } finally {
    await core.close();
  }
});

// fails if: the text the Core extracted, or the file's name, reaches a log line of the Connectors
it("neither the extracted text nor the name of a file reaches the logs", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  try {
    const canary = "zqcanaryxv";
    core.willExtract(extracted([{ level: 1, prefix: `${canary} title`, content: `${canary} text` }]));
    core.willExtract({ status: 422, code: "file_unreadable" });
    const lines: string[] = [];
    const { app: _app, launcher, deps } = appWith({ coreUrl: core.url });
    const app = createApp(
      { ...deps, logger: createJsonLogger({ level: "debug", write: (line) => lines.push(line) }) },
      { apiToken: API_TOKEN },
    );

    const sent = await app.request("/v1/files", upload({ name: `${canary}.pptx`, kind: "pptx", body: PDF_BYTES }));
    const broken = await app.request("/v1/files", upload({ name: `${canary}.pdf`, kind: "pdf", body: PDF_BYTES }));
    const [launched] = launcher.launched;
    if (launched === undefined) throw new Error("the file was not put on the queue");
    await sendUpsert(
      { ...deps, logger: createJsonLogger({ level: "debug", write: (line) => lines.push(line) }) },
      {
        workspaceId: workspaceA,
        upsertId: launched.upsertId,
        attempt: 1,
      },
    );

    expect([sent.status, broken.status]).toEqual([202, 202]);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((line) => line.includes(canary))).toEqual([]);
  } finally {
    await core.close();
  }
});
