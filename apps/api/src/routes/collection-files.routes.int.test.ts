import {
  CollectionResponse,
  fromPublicId,
  InviteSentResponse,
  LibraryFileListResponse,
  LibraryFileResponse,
  MeResponse,
  Problem,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #911: whoever maintains a Collection sends files straight to it (ADR-0101, amended); a reader is refused with 403,
// and whoever does not see the Collection gets 404, before anything reaches the Connectors.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return { session };
}

/** The Owner invites `account`, who joins as a member. */
async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

const upload = (app: App, session: Headers, path: string, file: { name: string; body: string }) => {
  const form = new FormData();
  form.set("file", new File([file.body], file.name));
  return app.request(`${path}/files`, { method: "POST", headers: session, body: form });
};

/** A restricted Collection "People" with Grace maintaining it, Bob reading it and Linus in another workspace. */
async function scenario(deps: TestDeps) {
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const maintainer = await memberOf(app, deps, owner.session, grace);
  const reader = await memberOf(app, deps, owner.session, bob);
  const foreign = await ownerOf(app, deps, linus, "Globex");
  const collection = await expectJson(
    await send(app, owner.session, "POST", "/collections", { name: "People", audience: "restricted", items: [] }),
    201,
    CollectionResponse,
  );
  const path = `/collections/${collection.id}`;
  const grant = (userId: string, role: "reader" | "maintainer") =>
    send(app, owner.session, "PATCH", `${path}/grants/${userId}`, { role });
  expect((await grant(maintainer.userId, "maintainer")).status).toBe(204);
  expect((await grant(reader.userId, "reader")).status).toBe(204);
  return { app, owner, maintainer, reader, foreign, path };
}

// fails if: the maintainer's file is refused, is not answered as the Library's file, or does not join the Collection
it("a maintainer sends a file to the Collection, gets 202 with the file, and the Collection lists it", async () => {
  const deps = makeTestDeps();
  const { app, maintainer, path } = await scenario(deps);

  const sent = await expectJson(
    await upload(app, maintainer.session, path, { name: "Handbook.md", body: "# Handbook" }),
    202,
    LibraryFileResponse,
  );
  const opened = await expectJson(await app.request(path, { headers: maintainer.session }), 200, CollectionResponse);

  expect({ name: sent.name, kind: sent.kind, status: sent.status, uploadedBy: sent.uploadedBy }).toEqual({
    name: "Handbook.md",
    kind: "md",
    status: "queued",
    uploadedBy: { id: maintainer.userId, name: "Grace" },
  });
  expect(opened.items.map((item) => ({ nodeId: item.nodeId, title: item.title, nodeKind: item.nodeKind }))).toEqual([
    { nodeId: sent.id, title: "Handbook.md", nodeKind: "file" },
  ]);
  expect(fromPublicId("file", sent.id)).not.toBeNull();
});

// fails if: a reader sends, whoever does not see the Collection learns it exists, or a refusal reaches the Connectors
it("a reader gets 403, and a person of another workspace 404, with nothing sent to the Connectors", async () => {
  const deps = makeTestDeps();
  const { app, reader, foreign, path } = await scenario(deps);

  const refused = await expectJson(
    await upload(app, reader.session, path, { name: "Notes.md", body: "# Notes" }),
    403,
    Problem,
  );
  const hidden = await expectJson(
    await upload(app, foreign.session, path, { name: "Notes.md", body: "# Notes" }),
    404,
    Problem,
  );

  expect(refused.code).toBe("forbidden");
  expect(hidden.code).toBe("not_found");
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: sending to a Collection opens the Library's own list of files, or its sources, to the maintainer
it("a maintainer who sent a file is still refused the Library's files and data sources", async () => {
  const deps = makeTestDeps();
  const { app, maintainer, path } = await scenario(deps);
  await expectJson(
    await upload(app, maintainer.session, path, { name: "Handbook.md", body: "# Handbook" }),
    202,
    LibraryFileResponse,
  );

  const files = await expectJson(await app.request("/library/files", { headers: maintainer.session }), 403, Problem);
  const sources = await expectJson(
    await app.request("/library/data-sources", { headers: maintainer.session }),
    403,
    Problem,
  );

  expect([files.code, sources.code]).toEqual(["forbidden", "forbidden"]);
});

const MB = 1024 * 1024;
const TOO_LARGE = { title: "The file is too large", detail: "file: Send a file of at most 1 MB." };
const NOT_TAKEN = {
  title: "The Library does not take this type of file yet",
  detail: "file: Send a Markdown (.md) or text (.txt) file.",
};

// fails if: the limits of the Library do not hold for a file sent to a Collection, or answer without their words
it.each([
  {
    name: "a file one byte past the limit",
    file: { name: "Big.txt", body: "x".repeat(MB + 1) },
    status: 413,
    words: TOO_LARGE,
  },
  {
    name: "a body past the form's room",
    file: { name: "Huge.txt", body: "x".repeat(MB + 70 * 1024) },
    status: 413,
    words: TOO_LARGE,
  },
  { name: "a PDF", file: { name: "Deck.pdf", body: "%PDF-1.7" }, status: 415, words: NOT_TAKEN },
])("$name is refused with its code and words, before the Connectors", async ({ file, status, words }) => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: MB, kinds: ["md", "txt"] } });
  const { app, maintainer, path } = await scenario(deps);

  const refused = await expectJson(await upload(app, maintainer.session, path, file), status, Problem);

  expect({ code: refused.code, title: refused.title, detail: refused.detail }).toEqual({
    code: status === 413 ? "payload_too_large" : "file_type_not_supported",
    ...words,
  });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: the body limit leaves no room for the form, so a file of exactly the limit is refused
it("a maintainer sends a file of exactly the limit, and it reaches the Connectors", async () => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: 1024, kinds: ["md", "txt"] } });
  const { app, maintainer, path } = await scenario(deps);

  const sent = await expectJson(
    await upload(app, maintainer.session, path, { name: "Full.txt", body: "x".repeat(1024) }),
    202,
    LibraryFileResponse,
  );

  expect(sent.sizeBytes).toBe(1024);
});

// fails if: a body past the limit is read whole before it is refused, reaching who sends it first
it("a body past the limit and the form's room is refused as too large before who sends it is checked", async () => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: 1024, kinds: ["md", "txt"] } });
  const { app, reader, path } = await scenario(deps);

  const refused = await expectJson(
    await upload(app, reader.session, path, { name: "Huge.txt", body: "x".repeat(70 * 1024) }),
    413,
    Problem,
  );

  expect(refused.code).toBe("payload_too_large");
});

// fails if: an upload to a Collection is not counted by its outcome, or one who does not see it is counted otherwise
it("each upload to a Collection is counted by its outcome only", async () => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: 1024, kinds: ["md", "txt"] } });
  const { app, maintainer, reader, foreign, path } = await scenario(deps);
  const counted = recordMetricsInMemory();
  const outcomes = async () =>
    new Map(
      (await counted("agora.library.upload.count"))
        .flatMap((metric) => metric.points)
        .map((point) => [point.attributes["agora.library.upload.outcome"], point.value]),
    );

  await upload(app, maintainer.session, path, { name: "Plan.md", body: "# Plan" });
  await upload(app, reader.session, path, { name: "Plan.md", body: "# Plan" });
  await upload(app, foreign.session, path, { name: "Plan.md", body: "# Plan" });
  await upload(app, maintainer.session, path, { name: "Big.txt", body: "x".repeat(1025) });
  await upload(app, maintainer.session, path, { name: "Huge.txt", body: "x".repeat(70 * 1024) });
  await upload(app, maintainer.session, path, { name: "Deck.pdf", body: "%PDF-1.7" });

  expect(Object.fromEntries(await outcomes())).toEqual({
    accepted: 1,
    forbidden: 2,
    file_too_large: 2,
    file_type_not_supported: 1,
  });
});

// fails if: a folder file is not marked on the Collection, a maintainer or an Owner cannot remove it, a reader or a
// person of another workspace can, or a file of the Library answers other than 404 (#955)
it("a maintainer and an Owner remove a file of the folder; a reader gets 403, another workspace and a Library file 404", async () => {
  const deps = makeTestDeps();
  const { app, owner, maintainer, reader, foreign, path } = await scenario(deps);
  const sendFile = async (name: string) =>
    expectJson(await upload(app, maintainer.session, path, { name, body: "# Notes" }), 202, LibraryFileResponse);
  const first = await sendFile("Notes.md");
  const second = await sendFile("Plan.md");
  const library = new FormData();
  library.set("file", new File(["# Handbook"], "Handbook.md"));
  const handbook = await expectJson(
    await app.request("/library/files", { method: "POST", headers: owner.session, body: library }),
    202,
    LibraryFileResponse,
  );
  const remove = (session: Headers, fileId: string) => send(app, session, "DELETE", `${path}/files/${fileId}`);
  const opened = await expectJson(await app.request(path, { headers: maintainer.session }), 200, CollectionResponse);
  expect(opened.items.map((item) => item.inCollectionFolder)).toEqual([true, true]);

  const refused = await expectJson(await remove(reader.session, first.id), 403, Problem);
  const hidden = await expectJson(await remove(foreign.session, first.id), 404, Problem);
  const elsewhere = await expectJson(await remove(maintainer.session, handbook.id), 404, Problem);
  expect([refused.code, hidden.code, elsewhere.code]).toEqual(["forbidden", "not_found", "not_found"]);
  expect((await remove(maintainer.session, first.id)).status).toBe(204);
  expect((await remove(owner.session, second.id)).status).toBe(204);

  const after = await expectJson(await app.request(path, { headers: owner.session }), 200, CollectionResponse);
  expect(after.items).toEqual([]);
  const files = await expectJson(
    await app.request("/library/files", { headers: owner.session }),
    200,
    LibraryFileListResponse,
  );
  expect(files.files.map((file) => file.name)).toEqual(["Handbook.md"]);
  expect((await remove(owner.session, "file_not-an-id")).status).toBe(400);
});

// fails if: the Connectors down answer as a removal done, or with a code the web does not read (#955)
it("removing a file of the folder while the Connectors are down answers 503", async () => {
  const deps = makeTestDeps();
  const { app, maintainer, path } = await scenario(deps);
  const sent = await expectJson(
    await upload(app, maintainer.session, path, { name: "Notes.md", body: "# Notes" }),
    202,
    LibraryFileResponse,
  );
  deps.librarySources.failRemovals();

  const refused = await expectJson(
    await send(app, maintainer.session, "DELETE", `${path}/files/${sent.id}`),
    503,
    Problem,
  );

  expect({ code: refused.code, title: refused.title, detail: refused.detail }).toEqual({
    code: "source_unavailable",
    title: "The Library did not answer",
    detail: "Try again in a few minutes.",
  });
});
