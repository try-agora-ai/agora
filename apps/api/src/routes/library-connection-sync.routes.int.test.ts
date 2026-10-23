import {
  ConnectionRootListResponse,
  ConnectionSyncResponse,
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  Problem,
  StartConnectionResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #251: an Owner lists the roots of a Notion Connection, selects what to sync and reads how the sync stands.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const handbook = { id: "notion-0f3c1e2a-1111-4c1a-9a1e-000000000001", kind: "page" as const, title: "Handbook" };
const tasks = { id: "notion-database-0f3c1e2a-2222-4c1a-9a1e-000000000002", kind: "database" as const, title: "Tasks" };

const sendJson = (app: App, session: Headers, method: string, path: string, body: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await sendJson(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return { session };
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await sendJson(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await sendJson(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session };
}

/** The Owner connects Notion by OAuth (#247) and gets the Connection's public id. */
async function connectNotion(app: App, deps: TestDeps, session: Headers): Promise<string> {
  const { authorizationUrl } = await expectJson(
    await sendJson(app, session, "POST", "/library/connections/start", { provider: "notion" }),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approve(authorizationUrl, { id: "notion-ws-1", name: "Acme", email: null });
  const returned = await app.request(`/library/connections/callback?${new URLSearchParams(back)}`, {
    headers: session,
  });
  const connected = new URL(returned.headers.get("location") ?? "").searchParams.get("connected") ?? "";
  deps.librarySources.willListRoots(fromPublicId("connection", connected) ?? "", [handbook, tasks]);
  return connected;
}

const roots = (app: App, session: Headers, connection: string) =>
  app.request(`/library/connections/${connection}/roots`, { headers: session });
// #318: the Owner asks for the roots to be read again.
const refresh = (app: App, session: Headers, connection: string) =>
  app.request(`/library/connections/${connection}/roots/refresh`, { method: "POST", headers: session });
const select = (app: App, session: Headers, connection: string, rootIds: string[]) =>
  sendJson(app, session, "PUT", `/library/connections/${connection}/selection`, { rootIds });
const sync = (app: App, session: Headers, connection: string) =>
  app.request(`/library/connections/${connection}/sync`, { headers: session });

// fails if: the roots, the selection or the sync do not reach the Owner in the contract's form
it("an Owner lists the roots, selects one and reads the sync it started", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);

  const listed = await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  const selected = await expectJson(
    await select(app, owner.session, connection, [handbook.id]),
    202,
    ConnectionSyncResponse,
  );
  const read = await expectJson(await sync(app, owner.session, connection), 200, ConnectionSyncResponse);

  expect(listed).toEqual({
    roots: [
      { ...handbook, selected: false },
      { ...tasks, selected: false },
    ],
    readAt: "2026-10-23T09:00:00.000Z",
    reading: false,
  });
  const syncing = {
    connectionState: "authorized",
    reconnectReason: null,
    status: "syncing",
    selection: [handbook.id],
    documents: 0,
    truncated: 0,
    failed: 0,
    skipped: { unsupportedType: 0, tooLarge: 0 },
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
    errorCode: null,
  };
  expect(selected).toEqual(syncing);
  expect(read).toEqual(syncing);
});

// fails if: a member reaches the roots, the selection or the sync
it("a member is refused the roots, the selection and the sync, with the code of a permission error", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const connection = await connectNotion(app, deps, owner.session);

  for (const response of [
    await roots(app, member.session, connection),
    await refresh(app, member.session, connection),
    await select(app, member.session, connection, [handbook.id]),
    await sync(app, member.session, connection),
  ]) {
    expect((await expectJson(response, 403, Problem)).code).toBe("forbidden");
  }
  expect(deps.librarySources.connectors).toEqual([]);
});

// fails if: an Owner's refresh does not reach the Connectors, or does not answer the roots with the read under way
it("an Owner asks for the roots to be read again and gets them as last read, with the read under way", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);

  const refreshed = await expectJson(await refresh(app, owner.session, connection), 202, ConnectionRootListResponse);

  expect(refreshed).toEqual({
    roots: [
      { ...handbook, selected: false },
      { ...tasks, selected: false },
    ],
    readAt: "2026-10-23T09:00:00.000Z",
    reading: true,
  });
  expect(deps.librarySources.refreshes).toEqual([fromPublicId("connection", connection)]);
});

// fails if: an Owner of another workspace learns the Connection exists
it("an Owner of another workspace gets 404 for the roots, the selection and the sync of this Connection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectNotion(app, deps, owner.session);

  for (const response of [
    await roots(app, outsider.session, connection),
    await refresh(app, outsider.session, connection),
    await select(app, outsider.session, connection, [handbook.id]),
    await sync(app, outsider.session, connection),
  ]) {
    expect((await expectJson(response, 404, Problem)).code).toBe("not_found");
  }
  expect(deps.librarySources.connectors).toEqual([]);
});

// fails if: a root the integration does not see, or Notion down, is answered as anything but its own code
it("a root the integration does not see is refused as not found, and Notion down as the source unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);

  const unknownRoot = "notion-0f3c1e2a-9999-4c1a-9a1e-000000000009";
  expect((await expectJson(await select(app, owner.session, connection, [unknownRoot]), 422, Problem)).code).toBe(
    "node_not_found",
  );
  deps.librarySources.sourceDown();
  expect((await expectJson(await roots(app, owner.session, connection), 503, Problem)).code).toBe("source_unavailable");
  expect((await expectJson(await select(app, owner.session, connection, [handbook.id]), 503, Problem)).code).toBe(
    "source_unavailable",
  );
});

// fails if: a body the contract refuses (the same root twice, an id that is not Notion's) reaches the Connectors
it("a selection with the same root twice or an id that is not a node of Notion is refused before the Connectors", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);

  for (const rootIds of [[handbook.id, handbook.id], ["file_0199e5c2-0000-7000-8000-0000000000f1"]]) {
    expect((await expectJson(await select(app, owner.session, connection, rootIds), 400, Problem)).code).toBe(
      "validation_failed",
    );
  }
  expect(deps.librarySources.connectors).toEqual([]);
});

// #253: the same routes for a Google Drive Connection: its roots are folders and shared drives.
const driveFolder = { id: "gdrive-1Handbook0000000000000000folder", kind: "folder" as const, title: "Handbook" };
const sharedDrive = { id: "gdrive-0AEngineering000000Uk9PVA", kind: "shared_drive" as const, title: "Engineering" };

/** The Owner connects Google Drive by OAuth (#247) and gets the Connection's public id. */
async function connectDrive(app: App, deps: TestDeps, session: Headers): Promise<string> {
  const { authorizationUrl } = await expectJson(
    await sendJson(app, session, "POST", "/library/connections/start", { provider: "google_drive" }),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approve(authorizationUrl, {
    id: "google-sub-1",
    name: "Agora admin",
    email: "agora-admin@acme.test",
  });
  const returned = await app.request(`/library/connections/callback?${new URLSearchParams(back)}`, {
    headers: session,
  });
  const connected = new URL(returned.headers.get("location") ?? "").searchParams.get("connected") ?? "";
  deps.librarySources.willListRoots(fromPublicId("connection", connected) ?? "", [driveFolder, sharedDrive]);
  return connected;
}

// fails if: an Owner cannot list, select or read the sync of a Google Drive Connection, or its connector is not one
// of Google Drive, or the sync does not say how many files it skipped
it("an Owner lists the folders and shared drives of a Google Drive Connection, selects a folder and reads the sync", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectDrive(app, deps, owner.session);

  const listed = await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  const selected = await expectJson(
    await select(app, owner.session, connection, [driveFolder.id]),
    202,
    ConnectionSyncResponse,
  );

  expect(listed).toEqual({
    roots: [
      { ...driveFolder, selected: false },
      { ...sharedDrive, selected: false },
    ],
    readAt: "2026-10-23T09:00:00.000Z",
    reading: false,
  });
  expect(selected).toMatchObject({
    status: "syncing",
    selection: [driveFolder.id],
    skipped: { unsupportedType: 0, tooLarge: 0 },
  });
  expect(deps.librarySources.connectors.map((connector) => connector.provider)).toEqual(["google_drive"]);
});

// fails if: a member reaches the roots, the selection or the sync of a Google Drive Connection
it("a member is refused the roots, the selection and the sync of a Google Drive Connection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const connection = await connectDrive(app, deps, owner.session);

  for (const response of [
    await roots(app, member.session, connection),
    await select(app, member.session, connection, [driveFolder.id]),
    await sync(app, member.session, connection),
  ]) {
    expect((await expectJson(response, 403, Problem)).code).toBe("forbidden");
  }
  expect(deps.librarySources.connectors).toEqual([]);
});

// fails if: an Owner of another workspace learns the Google Drive Connection exists
it("an Owner of another workspace gets 404 for the roots, the selection and the sync of a Google Drive Connection", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectDrive(app, deps, owner.session);

  for (const response of [
    await roots(app, outsider.session, connection),
    await select(app, outsider.session, connection, [driveFolder.id]),
    await sync(app, outsider.session, connection),
  ]) {
    expect((await expectJson(response, 404, Problem)).code).toBe("not_found");
  }
  expect(deps.librarySources.connectors).toEqual([]);
});
