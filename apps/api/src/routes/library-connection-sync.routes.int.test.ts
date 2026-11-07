import {
  CollectionResponse,
  ConnectionChildListResponse,
  ConnectionDocumentListResponse,
  ConnectionRootListResponse,
  ConnectionSyncResponse,
  ConnectionUsersResponse,
  DataSourceListResponse,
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
// No Connection has this id: a member is refused for it as for one that exists, so the 403 tells nothing of either.
const NO_CONNECTION = "connection_0199e5c2-7f3a-7b4c-8d5e-000000000000";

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
    needsReconnectingSince: null,
    delayedCode: null,
    delayedSince: null,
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

const children = (app: App, session: Headers, connection: string, node: { id: string; kind: string }) =>
  app.request(
    `/library/connections/${connection}/children?${new URLSearchParams({ nodeId: node.id, kind: node.kind })}`,
    {
      headers: session,
    },
  );
const documents = (app: App, session: Headers, connection: string, query: Record<string, string>) =>
  app.request(`/library/connections/${connection}/documents?${new URLSearchParams(query)}`, { headers: session });

// fails if: the choice of what to sync cannot open a root into what is under it, a member opens it or learns from the
// refusal whether the Connection exists, or an Owner of another workspace learns it exists (#298)
it("an Owner opens a root into what is under it; a member is refused, and another workspace gets 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const other = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectNotion(app, deps, owner.session);
  const holidays = { id: "notion-0f3c1e2a-3333-4c1a-9a1e-000000000003", kind: "page" as const, title: "Holidays" };
  deps.librarySources.willListChildren(fromPublicId("connection", connection) ?? "", handbook.id, [holidays, tasks]);

  const opened = await expectJson(
    await children(app, owner.session, connection, handbook),
    200,
    ConnectionChildListResponse,
  );
  const refused = await expectJson(await children(app, member.session, connection, handbook), 403, Problem);
  const refusedMissing = await expectJson(await children(app, member.session, NO_CONNECTION, handbook), 403, Problem);
  const elsewhere = await expectJson(await children(app, other.session, connection, handbook), 404, Problem);
  const unseen = await expectJson(
    await children(app, owner.session, connection, { id: "notion-0f3c1e2a-9999-4c1a-9a1e-000000000009", kind: "page" }),
    404,
    Problem,
  );

  expect(opened).toEqual({ children: [holidays, tasks] });
  expect([refused.code, refusedMissing.code, elsewhere.code, unseen.code]).toEqual([
    "forbidden",
    "forbidden",
    "not_found",
    "node_not_found",
  ]);
});

// fails if: the Connection's page cannot list its cut and skipped documents by name and the place they sit in, page by
// page, a member reads them or learns from the refusal whether the Connection exists, or an Owner of another workspace
// learns it exists (#298)
it("an Owner reads the cut and the skipped of a Connection, named by the Core, page by page; others are refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const other = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectNotion(app, deps, owner.session);
  await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  const me = await expectJson(await app.request("/me", { headers: owner.session }), 200, MeResponse);
  const dataSourceId = await deps.libraryIndex.ensureDataSource(
    fromPublicId("workspace", me.workspace?.id ?? "") ?? "",
    {
      connectionId: connection,
      name: "Notion",
      kind: "notion",
    },
  );
  const page = (n: number) => `notion-0f3c1e2a-4444-4c1a-9a1e-00000000000${n}`;
  deps.libraryIndex.addNode(dataSourceId, { id: handbook.id, title: "Handbook", kind: "page" });
  deps.libraryIndex.addNode(dataSourceId, {
    id: page(1),
    title: "All-hands 2025",
    kind: "page",
    parentId: handbook.id,
  });
  deps.libraryIndex.addNode(dataSourceId, { id: page(2), title: "API reference", kind: "page", parentId: handbook.id });
  deps.librarySources.willListDocuments(fromPublicId("connection", connection) ?? "", [
    { id: page(1), kind: "page", parentId: handbook.id, name: null, reason: "cut" },
    { id: page(2), kind: "page", parentId: handbook.id, name: null, reason: "cut" },
    { id: page(3), kind: "page", parentId: null, name: null, reason: "cut" },
  ]);

  const first = await expectJson(
    await documents(app, owner.session, connection, { list: "cut", limit: "2" }),
    200,
    ConnectionDocumentListResponse,
  );
  const second = await expectJson(
    await documents(app, owner.session, connection, { list: "cut", limit: "2", after: first.nextCursor ?? "" }),
    200,
    ConnectionDocumentListResponse,
  );
  const skipped = await expectJson(
    await documents(app, owner.session, connection, { list: "skipped" }),
    200,
    ConnectionDocumentListResponse,
  );
  const refused = await expectJson(await documents(app, member.session, connection, { list: "cut" }), 403, Problem);
  const refusedMissing = await expectJson(
    await documents(app, member.session, NO_CONNECTION, { list: "cut" }),
    403,
    Problem,
  );
  const elsewhere = await expectJson(await documents(app, other.session, connection, { list: "cut" }), 404, Problem);

  expect(first.documents).toEqual([
    { id: page(1), kind: "page", title: "All-hands 2025", parentTitle: "Handbook", reason: "cut" },
    { id: page(2), kind: "page", title: "API reference", parentTitle: "Handbook", reason: "cut" },
  ]);
  expect(second).toEqual({
    documents: [{ id: page(3), kind: "page", title: null, parentTitle: null, reason: "cut" }],
    nextCursor: null,
  });
  expect(skipped).toEqual({ documents: [], nextCursor: null });
  expect([refused.code, refusedMissing.code, elsewhere.code]).toEqual(["forbidden", "forbidden", "not_found"]);
});

// fails if: a delayed sync (#317) reads as one nothing delays, or without since when
it("a delayed sync says why, as a code, and since when", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);
  await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  await expectJson(await select(app, owner.session, connection, [handbook.id]), 202, ConnectionSyncResponse);
  deps.librarySources.delaySync(
    fromPublicId("connection", connection) ?? "",
    "notion_unavailable",
    new Date("2026-10-24T10:00:00.000Z"),
  );

  const read = await expectJson(await sync(app, owner.session, connection), 200, ConnectionSyncResponse);

  expect(read).toMatchObject({ delayedCode: "notion_unavailable", delayedSince: "2026-10-24T10:00:00.000Z" });
});

// fails if: a Connection that needs reconnecting does not say since when (#298)
it("a Connection that needs reconnecting says since when", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connection = await connectNotion(app, deps, owner.session);
  await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  deps.librarySources.needReconnecting(
    fromPublicId("connection", connection) ?? "",
    "provider_unauthorized",
    new Date("2026-10-16T11:02:00.000Z"),
  );

  const read = await expectJson(await sync(app, owner.session, connection), 200, ConnectionSyncResponse);

  expect(read).toMatchObject({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
    needsReconnectingSince: "2026-10-16T11:02:00.000Z",
  });
});

// fails if: a Connection's Used by does not name the Collections that hold its content, or reaches a member or another
// workspace, which get 404 as for a Connection that does not exist (#429)
it("an Owner reads which Collections hold a Connection; a member and another workspace get 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectNotion(app, deps, owner.session);
  // Listing the roots the first time gives the Connection its data source in the Core.
  await expectJson(await roots(app, owner.session, connection), 200, ConnectionRootListResponse);
  const me = await expectJson(await app.request("/me", { headers: owner.session }), 200, MeResponse);
  const [source] = await deps.libraryIndex.listDataSources(fromPublicId("workspace", me.workspace?.id ?? "") ?? "");
  const made = await expectJson(
    await sendJson(app, owner.session, "POST", "/collections", {
      name: "Handbook",
      items: [{ dataSourceId: `datasource_${source?.id}` }],
    }),
    201,
    CollectionResponse,
  );
  const usedBy = (session: Headers) =>
    app.request(`/library/connections/${connection}/collections`, { headers: session });

  expect(await expectJson(await usedBy(owner.session), 200, ConnectionUsersResponse)).toEqual({
    collections: [{ id: made.id, name: "Handbook" }],
  });
  for (const session of [member.session, outsider.session]) {
    const refused = await usedBy(session);
    expect([refused.status, (await Problem.parseAsync(await refused.json())).code]).toEqual([404, "not_found"]);
  }
});

// #739: New collection from a Connection sends the roots it syncs under the data source the web finds by the
// Connection's name and kind, through the existing route.

// fails if: the data source of a Connection is not named and kinded as the Connection, so the web cannot find it, or
// a Collection of the roots it syncs is not created with them, or is created before the sync brings them
it("a Collection of the roots a Notion Connection syncs is created under its data source once the sync brings them", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const other = await ownerOf(app, deps, linus, "Globex");
  const connection = await connectNotion(app, deps, owner.session);
  await expectJson(await select(app, owner.session, connection, [handbook.id, tasks.id]), 202, ConnectionSyncResponse);

  const { dataSources } = await expectJson(
    await app.request("/library/data-sources", { headers: owner.session }),
    200,
    DataSourceListResponse,
  );
  expect(dataSources.map(({ name, kind }) => ({ name, kind }))).toEqual([{ name: "Notion", kind: "notion" }]);
  const dataSourceId = dataSources[0]?.id ?? "";
  const body = {
    name: "Notion · Handbook and Tasks",
    items: [
      { dataSourceId, nodeId: handbook.id },
      { dataSourceId, nodeId: tasks.id },
    ],
  };

  const early = await expectJson(await sendJson(app, owner.session, "POST", "/collections", body), 400, Problem);
  expect(early.code).toBe("node_not_found");

  const bare = fromPublicId("dataSource", dataSourceId) ?? "";
  deps.libraryIndex.addNode(bare, { id: handbook.id, title: "Handbook", kind: "notion_page" });
  deps.libraryIndex.addNode(bare, { id: tasks.id, title: "Tasks", kind: "notion_database" });
  const created = await expectJson(
    await sendJson(app, owner.session, "POST", "/collections", body),
    201,
    CollectionResponse,
  );
  expect(created.name).toBe("Notion · Handbook and Tasks");
  expect(created.items).toEqual([
    { dataSourceId, nodeId: handbook.id, title: "Handbook", nodeKind: "notion_page", inCollectionFolder: false },
    { dataSourceId, nodeId: tasks.id, title: "Tasks", nodeKind: "notion_database", inCollectionFolder: false },
  ]);

  const elsewhere = await expectJson(await sendJson(app, other.session, "POST", "/collections", body), 400, Problem);
  expect(elsewhere.code).toBe("data_source_not_found");
});
