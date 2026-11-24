import {
  AttachmentResponse,
  CollectionResponse,
  fromPublicId,
  LibraryFileListResponse,
  LibraryFileResponse,
  Problem,
  RoomListResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { setWorkspacePlan, takeStorageSnapshots } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0159 (#1350): an upload that would take the workspace past its plan's limit of files kept is refused, with the
// billing switch on; the internal plan and the switch off never refuse.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const GB = 1_000_000_000;
const on = { enforcement: "on", runReserveMillicredits: 5_000 } as const;
const byGabriel = { actor: "operator:gabriel" };

const LIMIT_DETAIL =
  "file: This workspace reached its plan's storage limit. Remove files or upgrade the plan to upload more.";

const sendJson = (app: App, session: Headers, path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** A workspace of `account`, with its General Room and a Collection, whose snapshot measured `keptBytes` of files. */
async function workspaceOf(app: App, deps: TestDeps, account: typeof ada, name: string, keptBytes: number) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await sendJson(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  const workspaceId = fromPublicId("workspace", workspace.id) ?? "";
  const rooms = await expectJson(await app.request("/rooms", { headers: session }), 200, RoomListResponse);
  const collection = await expectJson(
    await sendJson(app, session, "/collections", { name: "People", audience: "open", items: [] }),
    201,
    CollectionResponse,
  );
  deps.librarySources.addAttachment(workspaceId, keptBytes);
  return { session, workspaceId, roomId: rooms.rooms[0]?.id ?? "", collectionId: collection.id };
}

type Workspace = Awaited<ReturnType<typeof workspaceOf>>;

/** The same 10-byte file sent the three ways a workspace keeps files: the Library, a Collection and a Room. */
function uploads(app: App, w: Workspace) {
  const send = (path: string) => {
    const form = new FormData();
    form.set("file", new File(["0123456789"], "Plan.md"));
    return app.request(path, { method: "POST", headers: w.session, body: form });
  };
  return {
    library: () => send("/library/files"),
    collection: () => send(`/collections/${w.collectionId}/files`),
    attachment: () => send(`/rooms/${w.roomId}/attachments`),
  };
}

// fails if: a file past the plan's limit reaches the Connectors, or is refused without the code and the words the web
// shows, by any of the three ways (issue #1350)
it("with the switch on, a file past the plan's limit is refused by the Library, a Collection and a Room", async () => {
  const deps = makeTestDeps({ billing: on });
  const app = createApp(deps);
  const acme = await workspaceOf(app, deps, ada, "Acme", GB - 5);
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  const send = uploads(app, acme);

  for (const refused of [await send.library(), await send.collection(), await send.attachment()]) {
    const body = await expectJson(refused, 402, Problem);
    expect([body.code, body.title, body.detail]).toEqual([
      "storage_limit_reached",
      "Storage limit reached",
      LIMIT_DETAIL,
    ]);
  }
  const listed = await expectJson(
    await app.request("/library/files", { headers: acme.session }),
    200,
    LibraryFileListResponse,
  );
  expect(listed.files).toEqual([]);
});

// fails if: one workspace's measure refuses another's upload, or a file within the limit is refused (issue #1350)
it("a workspace within its limit uploads while another past its own is refused", async () => {
  const deps = makeTestDeps({ billing: on });
  const app = createApp(deps);
  const acme = await workspaceOf(app, deps, ada, "Acme", GB - 5);
  const globex = await workspaceOf(app, deps, linus, "Globex", GB - 10);
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  await setWorkspacePlan(deps, globex, { plan: "trial", ...byGabriel });

  expect((await uploads(app, acme).library()).status).toBe(402);
  await expectJson(await uploads(app, globex).library(), 202, LibraryFileResponse);
});

// fails if: a workspace on the internal plan, or any with the switch off, is refused an upload (issue #1350)
it("the internal plan and the switch off never refuse an upload", async () => {
  const internal = makeTestDeps({ billing: on });
  const internalApp = createApp(internal);
  const acme = await workspaceOf(internalApp, internal, ada, "Acme", 5 * GB);
  await takeStorageSnapshots(internal);
  // ADR-0157: a workspace created on the web starts on the Trial; the operator puts it on the internal plan.
  await setWorkspacePlan(internal, acme, { plan: "internal", ...byGabriel });
  const sendInternal = uploads(internalApp, acme);
  await expectJson(await sendInternal.library(), 202, LibraryFileResponse);
  await expectJson(await sendInternal.collection(), 202, LibraryFileResponse);
  await expectJson(await sendInternal.attachment(), 201, AttachmentResponse);

  const off = makeTestDeps({ billing: { ...on, enforcement: "off" } });
  const offApp = createApp(off);
  const globex = await workspaceOf(offApp, off, linus, "Globex", 5 * GB);
  await takeStorageSnapshots(off);
  await setWorkspacePlan(off, globex, { plan: "trial", ...byGabriel });
  const sendOff = uploads(offApp, globex);
  await expectJson(await sendOff.library(), 202, LibraryFileResponse);
  await expectJson(await sendOff.collection(), 202, LibraryFileResponse);
  await expectJson(await sendOff.attachment(), 201, AttachmentResponse);
});
