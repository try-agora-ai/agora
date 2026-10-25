import { createServer } from "node:http";
import {
  CollectionResponse,
  ConnectionListResponse,
  fromPublicId,
  InviteSentResponse,
  LibraryFileListResponse,
  LibraryFileResponse,
  MeResponse,
  Problem,
  RoomCreatedResponse,
  StartConnectionResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { createConnectorsLibrarySources } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #316: an Owner removes a Connection or a file sent; the API checks who and whether a Room uses it, and asks the
// Connectors and the vault to take it out.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const sendJson = (app: App, session: Headers, path: string, body: unknown, method = "POST") =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const remove = (app: App, session: Headers, path: string) => app.request(path, { method: "DELETE", headers: session });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await sendJson(app, session, "/workspaces", { name }), 201, WorkspaceResponse);
  return { session, workspaceId: fromPublicId("workspace", workspace.id) ?? "" };
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await sendJson(app, owner, "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await sendJson(app, session, "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session };
}

/** A Connection to Notion of the Owner's workspace, with its data source in the faked Core; returns its public id. */
async function notionOf(app: App, deps: TestDeps, owner: Headers): Promise<string> {
  const started = await expectJson(
    await sendJson(app, owner, "/library/connections/start", { provider: "notion" }),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approve(started.authorizationUrl, {
    id: "notion-ws-1",
    name: "Acme wiki",
    email: null,
  });
  await app.request(`/library/connections/callback?${new URLSearchParams(back)}`, { headers: owner });
  const listed = await expectJson(
    await app.request("/library/connections", { headers: owner }),
    200,
    ConnectionListResponse,
  );
  const id = listed.connections[0]?.id ?? "";
  deps.librarySources.willListRoots(fromPublicId("connection", id) ?? "", []);
  // Listing the roots the first time creates the Connection's data source.
  expect((await app.request(`/library/connections/${id}/roots`, { headers: owner })).status).toBe(200);
  return id;
}

/** An address where nothing listens: a port opened and closed again. */
async function closedPort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

const connectionsOf = async (app: App, session: Headers) =>
  (await expectJson(await app.request("/library/connections", { headers: session }), 200, ConnectionListResponse))
    .connections;

// fails if: an Owner's removal is not answered 204 or leaves the Connection listed; a member's is not `forbidden`; an
// Owner of another workspace learns it exists
it("an Owner removes a Connection; a member gets forbidden and an Owner of another workspace not found", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const connectionId = await notionOf(app, deps, owner.session);

  const byMember = await expectJson(
    await remove(app, member.session, `/library/connections/${connectionId}`),
    403,
    Problem,
  );
  const byOutsider = await expectJson(
    await remove(app, outsider.session, `/library/connections/${connectionId}`),
    404,
    Problem,
  );
  const listedBefore = await connectionsOf(app, owner.session);
  const removed = await remove(app, owner.session, `/library/connections/${connectionId}`);
  const again = await remove(app, owner.session, `/library/connections/${connectionId}`);

  expect(byMember.code).toBe("forbidden");
  expect(byOutsider.code).toBe("not_found");
  expect(listedBefore.map((connection) => connection.id)).toEqual([connectionId]);
  expect([removed.status, again.status]).toEqual([204, 204]);
  expect(await connectionsOf(app, owner.session)).toEqual([]);
  expect(deps.librarySources.removedConnections.map((each) => each.connectionId)).toEqual([
    fromPublicId("connection", connectionId),
  ]);
});

// fails if: a Connection that feeds a Collection linked to a Room is removed, or the refusal does not carry the counts
it("a Connection that feeds a Collection linked to a Room is refused with source_in_use and the counts", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await notionOf(app, deps, owner.session);
  const [dataSource] = await deps.libraryIndex.listDataSources(owner.workspaceId);
  const collection = await expectJson(
    await sendJson(app, owner.session, "/collections", {
      name: "Wiki",
      items: [{ dataSourceId: toPublicId("dataSource", dataSource?.id ?? "") }],
    }),
    201,
    CollectionResponse,
  );
  const room = await expectJson(
    await sendJson(app, owner.session, "/rooms", { name: "Launch" }),
    201,
    RoomCreatedResponse,
  );
  const linked = await sendJson(app, owner.session, `/rooms/${room.id}/collections`, {
    collectionId: collection.id,
    eventId: crypto.randomUUID(),
  });
  expect(linked.status).toBe(201);

  const refused = await expectJson(
    await remove(app, owner.session, `/library/connections/${connectionId}`),
    409,
    Problem,
  );

  expect({ code: refused.code, roomCount: refused.roomCount, collectionCount: refused.collectionCount }).toEqual({
    code: "source_in_use",
    roomCount: 1,
    collectionCount: 1,
  });
  expect((await connectionsOf(app, owner.session)).map((connection) => connection.id)).toEqual([connectionId]);
});

// fails if: the Connectors down end in a 500 instead of the 503 the Owner tries again after
it("with the Connectors down the removal answers 503 source_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await notionOf(app, deps, owner.session);
  deps.librarySources.failRemovals();

  const failed = await expectJson(
    await remove(app, owner.session, `/library/connections/${connectionId}`),
    503,
    Problem,
  );

  expect(failed.code).toBe("source_unavailable");
});

// fails if: an Owner's removal of a file is not 204 or leaves it listed, a second one fails, a member's is not
// forbidden, an outsider's is not 404, or the name of the file reaches the log
it("an Owner removes a file twice; a member gets forbidden, an outsider not found, and the name stays out of the log", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const outsider = await ownerOf(app, deps, linus, "Globex");
  const form = new FormData();
  form.set("file", new File(["# Salaries\nSecret."], "Salaries-2026.md"));
  const sent = await expectJson(
    await app.request("/library/files", { method: "POST", headers: owner.session, body: form }),
    202,
    LibraryFileResponse,
  );
  const before = deps.logger.lines.length;

  const byMember = await expectJson(await remove(app, member.session, `/library/files/${sent.id}`), 403, Problem);
  const byOutsider = await expectJson(await remove(app, outsider.session, `/library/files/${sent.id}`), 404, Problem);
  const removed = await remove(app, owner.session, `/library/files/${sent.id}`);
  const again = await remove(app, owner.session, `/library/files/${sent.id}`);
  const listed = await expectJson(
    await app.request("/library/files", { headers: owner.session }),
    200,
    LibraryFileListResponse,
  );

  expect(byMember.code).toBe("forbidden");
  expect(byOutsider.code).toBe("not_found");
  expect([removed.status, again.status]).toEqual([204, 204]);
  expect(listed.files).toEqual([]);
  const logged = deps.logger.lines.slice(before);
  expect(logged.filter((line) => line.msg === "library file removal").map((line) => line.outcome)).toEqual([
    "forbidden",
    "not_found",
    "removed",
    "removed",
  ]);
  expect(JSON.stringify(logged)).not.toContain("Salaries");
});

// fails if: the Connectors that cannot be reached when the removal asks whether they list the file end in a 500 instead
// of the 503 the Owner tries again after
it("with the Connectors unreachable the removal of a file answers 503 source_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const form = new FormData();
  form.set("file", new File(["# Plan\nFriday."], "Plan.md"));
  const sent = await expectJson(
    await app.request("/library/files", { method: "POST", headers: owner.session, body: form }),
    202,
    LibraryFileResponse,
  );
  const withoutConnectors = createApp({
    ...deps,
    librarySources: createConnectorsLibrarySources({ url: await closedPort(), token: "token" }),
  });
  // Signed in already: the real fetch from here on, so the calls go to the closed port as in production.
  deps.oauth.restore();

  const failed = await expectJson(
    await remove(withoutConnectors, owner.session, `/library/files/${sent.id}`),
    503,
    Problem,
  );

  expect(failed.code).toBe("source_unavailable");
});
