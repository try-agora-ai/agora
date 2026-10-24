import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ROOTS_READ_AT } from "../../testing/fakes/library-sources.ts";
import { ownerOfNewWorkspace, type Person, personIn } from "../../testing/people.ts";
import { completeConnection } from "./complete-connection.ts";
import {
  getConnectionSync,
  listConnectionRoots,
  refreshConnectionRoots,
  selectConnectionRoots,
} from "./connection-sync.ts";
import { startConnection } from "./start-connection.ts";

// #251: an Owner lists the roots Notion shows the integration, selects what to sync and reads how the sync stands.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const handbook = { id: "notion-0f3c1e2a-1111-4c1a-9a1e-000000000001", kind: "page" as const, title: "Handbook" };
const tasks = { id: "notion-database-0f3c1e2a-2222-4c1a-9a1e-000000000002", kind: "database" as const, title: "Tasks" };

async function connectNotion(deps: TestDeps, owner: Person): Promise<string> {
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, {
    id: "notion-ws-1",
    name: "Acme wiki",
    email: null,
  });
  const connected = await completeConnection(deps, owner.auth, back);
  if (!connected.ok) throw new Error(connected.error.code);
  return connected.value.connectionId;
}

// fails if: the data source or the connector is created more than once, without the Connection's credential, or the
// roots are not the ones the Connectors list
it("an Owner lists the roots: the data source and the connector are created once, with the Connection's credential", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook, tasks]);

  const first = await listConnectionRoots(deps, owner.auth, { connectionId });
  const second = await listConnectionRoots(deps, owner.auth, { connectionId });

  const roots = [
    { ...handbook, selected: false },
    { ...tasks, selected: false },
  ];
  expect(first).toEqual({ ok: true, value: { roots, readAt: ROOTS_READ_AT, reading: false } });
  expect(second).toEqual({ ok: true, value: { roots, readAt: ROOTS_READ_AT, reading: false } });
  const dataSources = await deps.libraryIndex.listDataSources(owner.auth.workspaceId);
  expect(dataSources.map(({ name, kind }) => ({ name, kind }))).toEqual([{ name: "Notion", kind: "notion" }]);
  expect(deps.librarySources.connectors).toEqual([
    {
      workspaceId: owner.auth.workspaceId,
      connectionId,
      provider: "notion",
      dataSourceId: dataSources[0]?.id,
      credentialId: deps.connectionCredentials.credentials[0]?.id,
    },
  ]);
});

// fails if: an Owner's refresh does not reach the Connectors, or comes back without the read under way (#318)
it("an Owner asks for the roots to be read again, and gets them as last read with the read under way", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook]);

  const refreshed = await refreshConnectionRoots(deps, owner.auth, { connectionId });

  expect(refreshed).toEqual({
    ok: true,
    value: { roots: [{ ...handbook, selected: false }], readAt: ROOTS_READ_AT, reading: true },
  });
  expect(deps.librarySources.refreshes).toEqual([connectionId]);
  expect(deps.librarySources.connectors.map((connector) => connector.connectionId)).toEqual([connectionId]);
});

// fails if: the selection does not reach the Connectors, or the state read back is not theirs
it("an Owner selects a root and reads the sync the selection started", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook, tasks]);

  const selected = await selectConnectionRoots(deps, owner.auth, { connectionId, rootIds: [handbook.id] });
  const read = await getConnectionSync(deps, owner.auth, { connectionId });

  const syncing = {
    connectionState: "authorized",
    reconnectReason: null,
    status: "syncing",
    selection: [handbook.id],
    documents: 0,
    truncated: 0,
    failed: 0,
    skipped: { unsupportedType: 0, tooLarge: 0 },
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    finishedAt: null,
    errorCode: null,
    needsReconnectingSince: null,
    delayedCode: null,
    delayedSince: null,
  };
  expect(selected).toEqual({ ok: true, value: syncing });
  expect(read).toEqual({ ok: true, value: syncing });
  expect(await listConnectionRoots(deps, owner.auth, { connectionId })).toEqual({
    ok: true,
    value: {
      roots: [
        { ...handbook, selected: true },
        { ...tasks, selected: false },
      ],
      readAt: ROOTS_READ_AT,
      reading: false,
    },
  });
});

// fails if: a Connection without a selection reads as anything but not started
it("before any selection, the sync of a Connection is not started", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connectNotion(deps, owner);

  expect(await getConnectionSync(deps, owner.auth, { connectionId })).toEqual({
    ok: true,
    value: {
      connectionState: "authorized",
      reconnectReason: null,
      status: "not_started",
      selection: [],
      documents: 0,
      truncated: 0,
      failed: 0,
      skipped: { unsupportedType: 0, tooLarge: 0 },
      startedAt: null,
      finishedAt: null,
      errorCode: null,
      needsReconnectingSince: null,
      delayedCode: null,
      delayedSince: null,
    },
  });
});

// fails if: a member lists, selects or reads, or the Connectors are asked anything for them
it("a member does not list the roots, select nor read the sync, and nothing reaches the Connectors", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook]);

  const forbidden = { ok: false, error: { code: "forbidden" } };
  expect(await listConnectionRoots(deps, member.auth, { connectionId })).toEqual(forbidden);
  expect(await refreshConnectionRoots(deps, member.auth, { connectionId })).toEqual(forbidden);
  expect(await selectConnectionRoots(deps, member.auth, { connectionId, rootIds: [handbook.id] })).toEqual(forbidden);
  expect(await getConnectionSync(deps, member.auth, { connectionId })).toEqual(forbidden);
  expect(deps.librarySources.connectors).toEqual([]);
  expect(deps.librarySources.refreshes).toEqual([]);
  expect(await deps.libraryIndex.listDataSources(owner.auth.workspaceId)).toEqual([]);
});

// fails if: an Owner of another workspace reaches this workspace's Connection
it("an Owner of another workspace gets the Connection as not found, and nothing reaches the Connectors", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook]);

  const notFound = { ok: false, error: { code: "connection_not_found" } };
  expect(await listConnectionRoots(deps, outsider.auth, { connectionId })).toEqual(notFound);
  expect(await refreshConnectionRoots(deps, outsider.auth, { connectionId })).toEqual(notFound);
  expect(await selectConnectionRoots(deps, outsider.auth, { connectionId, rootIds: [handbook.id] })).toEqual(notFound);
  expect(await getConnectionSync(deps, outsider.auth, { connectionId })).toEqual(notFound);
  expect(deps.librarySources.connectors).toEqual([]);
  expect(deps.librarySources.refreshes).toEqual([]);
});

// fails if: a root the integration does not see is selected, or a Connection that does not exist is looked for
it("a root the integration does not see is refused, and a Connection that does not exist is not found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connectNotion(deps, owner);
  deps.librarySources.willListRoots(connectionId, [handbook]);

  expect(await selectConnectionRoots(deps, owner.auth, { connectionId, rootIds: [tasks.id] })).toEqual({
    ok: false,
    error: { code: "root_not_found" },
  });
  expect(await listConnectionRoots(deps, owner.auth, { connectionId: "0199e5c2-0000-7000-8000-00000000f11e" })).toEqual(
    { ok: false, error: { code: "connection_not_found" } },
  );
});

// fails if: a Google Drive Connection is not found, or its data source or connector is created as Notion's (#253)
it("an Owner lists the roots of a Google Drive Connection: its data source and connector are Google Drive's", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startConnection(deps, owner.auth, { provider: "google_drive" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, {
    id: "google-sub-1",
    name: "Agora admin",
    email: "agora-admin@acme.test",
  });
  const connected = await completeConnection(deps, owner.auth, back);
  if (!connected.ok) throw new Error(connected.error.code);
  const { connectionId } = connected.value;
  const folder = { id: "gdrive-1Handbook0000000000000000folder", kind: "folder" as const, title: "Handbook" };
  deps.librarySources.willListRoots(connectionId, [folder]);

  const listed = await listConnectionRoots(deps, owner.auth, { connectionId });

  expect(listed).toEqual({
    ok: true,
    value: { roots: [{ ...folder, selected: false }], readAt: ROOTS_READ_AT, reading: false },
  });
  const dataSources = await deps.libraryIndex.listDataSources(owner.auth.workspaceId);
  expect(dataSources.map(({ name, kind }) => ({ name, kind }))).toEqual([
    { name: "Google Drive", kind: "google_drive" },
  ]);
  expect(deps.librarySources.connectors.map((connector) => connector.provider)).toEqual(["google_drive"]);
});
