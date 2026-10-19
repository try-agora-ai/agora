import {
  fromPublicId,
  InviteSentResponse,
  LibraryFileListResponse,
  LibraryFileResponse,
  MeResponse,
  Problem,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #246: an Owner sends a text file to the Library; the API checks who and what, and hands it to the Connectors.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const sendJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await sendJson(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: fromPublicId("workspace", workspace.id) ?? "" };
}

/** The Owner invites `account`, who joins as a member. */
async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await sendJson(app, owner, "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await sendJson(app, session, "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session };
}

const upload = (app: App, session: Headers, file: { name: string; body: string | Uint8Array<ArrayBuffer> }) => {
  const form = new FormData();
  form.set("file", new File([file.body], file.name));
  return app.request("/library/files", { method: "POST", headers: session, body: form });
};

// fails if: the Owner's file does not reach the Connectors or is not listed, or a member's does
it("an Owner sends a Markdown file and it is listed as queued; a member is refused and nothing reaches the Connectors", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);

  const sent = await expectJson(
    await upload(app, owner.session, { name: "Plan.md", body: "# Plan\nFriday." }),
    202,
    LibraryFileResponse,
  );
  const refused = await expectJson(
    await upload(app, member.session, { name: "Notes.md", body: "# Notes" }),
    403,
    Problem,
  );
  const listed = await expectJson(
    await app.request("/library/files", { headers: owner.session }),
    200,
    LibraryFileListResponse,
  );

  expect({ name: sent.name, kind: sent.kind, sizeBytes: sent.sizeBytes, status: sent.status }).toEqual({
    name: "Plan.md",
    kind: "md",
    sizeBytes: 14,
    status: "queued",
  });
  expect(refused.code).toBe("forbidden");
  expect(listed.files.map((file) => [file.id, file.name, file.status])).toEqual([[sent.id, "Plan.md", "queued"]]);
  expect(deps.librarySources.received.map((file) => [file.name, new TextDecoder().decode(file.content)])).toEqual([
    ["Plan.md", "# Plan\nFriday."],
  ]);
});

// fails if: a file past the limit, of a type outside the list, or not text reaches the Connectors, or is refused
// without its code
it.each([
  {
    name: "a file one byte past the limit",
    file: { name: "Big.txt", body: "x".repeat(1025) },
    status: 413,
    code: "payload_too_large",
  },
  {
    name: "a body past the limit and the form's room",
    file: { name: "Huge.txt", body: "x".repeat(70 * 1024) },
    status: 413,
    code: "payload_too_large",
  },
  { name: "a PDF", file: { name: "Deck.pdf", body: "%PDF-1.7" }, status: 415, code: "file_type_not_supported" },
  {
    name: "a name without an extension",
    file: { name: "README", body: "text" },
    status: 415,
    code: "file_type_not_supported",
  },
  {
    name: "bytes that are not UTF-8 text",
    file: { name: "Notes.txt", body: new Uint8Array([0xff, 0xfe, 0x00]) },
    status: 415,
    code: "file_type_not_supported",
  },
])("$name is refused with its code, before the Connectors", async ({ file, status, code }) => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: 1024, kinds: ["md", "txt"] } });
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(await upload(app, owner.session, file), status, Problem);

  expect(refused.code).toBe(code);
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: the configured types are not the ones the API takes
it("a type left out of the configuration is refused even when the Library knows it", async () => {
  const deps = makeTestDeps({ libraryUpload: { maxBytes: 1024, kinds: ["md"] } });
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(await upload(app, owner.session, { name: "a.txt", body: "a" }), 415, Problem);
  const taken = await upload(app, owner.session, { name: "a.md", body: "a" });

  expect([refused.code, taken.status]).toEqual(["file_type_not_supported", 202]);
});

// fails if: the list does not show how the file's trip to the Core ended, or shows another workspace's files
it("the list shows each file indexed or cut at the ceiling, and another workspace lists none of them", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const plan = await expectJson(
    await upload(app, owner.session, { name: "Plan.md", body: "# Plan" }),
    202,
    LibraryFileResponse,
  );
  const log = await expectJson(
    await upload(app, owner.session, { name: "Log.txt", body: "long" }),
    202,
    LibraryFileResponse,
  );
  deps.librarySources.finish(fromPublicId("file", plan.id) ?? "", { status: "indexed", textBytes: 6 });
  deps.librarySources.finish(fromPublicId("file", log.id) ?? "", { status: "truncated", textBytes: 2 });

  const listed = await expectJson(
    await app.request("/library/files", { headers: owner.session }),
    200,
    LibraryFileListResponse,
  );
  const other = await expectJson(
    await app.request("/library/files", { headers: outsider.session }),
    200,
    LibraryFileListResponse,
  );

  expect(listed.files.map((file) => [file.name, file.status, file.textBytes])).toEqual([
    ["Log.txt", "truncated", 2],
    ["Plan.md", "indexed", 6],
  ]);
  expect(other.files).toEqual([]);
});

// fails if: the name or the text of a file sent reaches a log line (ADR-0014)
it("the log says a file was sent, with its size and type, and never its name nor its text", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  await expectJson(
    await upload(app, owner.session, { name: "Canary-name.md", body: "canary-text walks at midnight" }),
    202,
    LibraryFileResponse,
  );

  const sent = deps.logger.lines.filter((line) => line.msg === "library file sent");
  expect(sent.map(({ sizeBytes, kind }) => ({ sizeBytes, kind }))).toEqual([{ sizeBytes: 29, kind: "md" }]);
  expect(JSON.stringify(deps.logger.lines)).not.toMatch(/canary/i);
});
