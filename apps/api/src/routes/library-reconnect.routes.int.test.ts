import { createServer } from "node:http";
import {
  ConnectionErrorCode,
  ConnectionListResponse,
  ConnectionSyncResponse,
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  Problem,
  StartConnectionResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { createConnectorsLibrarySources, createVaultConnectionCredentials } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #255: an Owner reconnects a Connection whose credential stopped working, through the API, by the same OAuth flow
// as connecting (#247), with the vault, the providers and the Connectors faked.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const acmeWiki = { id: "notion-ws-1", name: "Acme wiki", email: null };

const sendJson = (app: App, session: Headers, path: string, body?: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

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

/** The browser coming back from the provider to the return route, with what the provider put in the address. */
const callback = (app: App, session: Headers, back: Record<string, string>) =>
  app.request(`/library/connections/callback?${new URLSearchParams(back)}`, { headers: session });

/** Where the return sent the browser, in the web. */
function landing(response: Response) {
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe("http://web.test/library/connections");
  return Object.fromEntries(location.searchParams);
}

/** An Owner connects Notion as `account`: the Connection's public id. */
async function connectNotion(app: App, deps: TestDeps, session: Headers) {
  const started = await expectJson(
    await sendJson(app, session, "/library/connections/start", { provider: "notion" }),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approve(started.authorizationUrl, acmeWiki);
  return landing(await callback(app, session, back)).connected ?? "";
}

const startReconnect = (app: App, session: Headers, connectionId: string) =>
  sendJson(app, session, `/library/connections/${connectionId}/reconnect`);

/** An address where nothing listens: a service that cannot be reached, by the real fetch. */
async function closedPort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

// fails if: the reconnection goes through the provider without the state naming the Connection, a return with another
// Notion workspace does not go back with reconnect_other_workspace and the account refused (#298), or a good one
// creates a second Connection
it("an Owner reconnects Notion: another workspace goes back with reconnect_other_workspace, the same one reconnects", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await connectNotion(app, deps, owner.session);

  const refusedUrl = (
    await expectJson(await startReconnect(app, owner.session, connectionId), 200, StartConnectionResponse)
  ).authorizationUrl;
  const refused = landing(
    await callback(
      app,
      owner.session,
      deps.connectionCredentials.approve(refusedUrl, {
        id: "notion-ws-2",
        name: "Globex",
        email: "agora-admin@globex.com",
      }),
    ),
  );
  const acceptedUrl = (
    await expectJson(await startReconnect(app, owner.session, connectionId), 200, StartConnectionResponse)
  ).authorizationUrl;
  const accepted = landing(
    await callback(app, owner.session, deps.connectionCredentials.approve(acceptedUrl, acmeWiki)),
  );
  const listed = await expectJson(
    await app.request("/library/connections", { headers: owner.session }),
    200,
    ConnectionListResponse,
  );

  expect(new URL(refusedUrl).pathname).toBe("/notion/authorize");
  expect(refused).toEqual({
    error: "reconnect_other_workspace",
    refused_name: "Globex",
    refused_email: "agora-admin@globex.com",
  });
  expect(ConnectionErrorCode.parse(refused.error)).toBe("reconnect_other_workspace");
  expect(accepted).toEqual({ reconnected: connectionId });
  expect(listed.connections.map(({ id, account }) => ({ id, account }))).toEqual([
    { id: connectionId, account: acmeWiki },
  ]);
  expect(deps.librarySources.reconnections).toEqual([
    { workspaceId: owner.workspaceId, connectionId: fromPublicId("connection", connectionId), accountChanged: false },
  ]);
});

// fails if: a member starts a reconnection, the refusal is not a permission error, or an Owner of another workspace
// learns the Connection exists
it("a member is refused with forbidden, and an Owner of another workspace gets the Connection as not found", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const connectionId = await connectNotion(app, deps, owner.session);
  const outsider = await ownerOf(app, deps, { subject: "google-ed", email: "ed@globex.test", name: "Ed" }, "Globex");

  const byMember = await expectJson(await startReconnect(app, member.session, connectionId), 403, Problem);
  const byOutsider = await expectJson(await startReconnect(app, outsider.session, connectionId), 404, Problem);

  expect(byMember.code).toBe("forbidden");
  expect(byOutsider.code).toBe("not_found");
});

// fails if: the state of the Connection is not read by the screen, or a Connection that needs reconnecting is shown
// as authorized
it("the sync of a Connection whose credential stopped working reads needs_reconnecting, with the reason", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await connectNotion(app, deps, owner.session);
  const bare = fromPublicId("connection", connectionId) ?? "";
  deps.librarySources.willListRoots(bare, []);
  await app.request(`/library/connections/${connectionId}/roots`, { headers: owner.session });
  deps.librarySources.needReconnecting(bare, "provider_unauthorized");

  const sync = await expectJson(
    await app.request(`/library/connections/${connectionId}/sync`, { headers: owner.session }),
    200,
    ConnectionSyncResponse,
  );

  expect(sync).toMatchObject({ connectionState: "needs_reconnecting", reconnectReason: "provider_unauthorized" });
});

// fails if: the vault that cannot be reached when a reconnection starts answers 500 instead of provider_unavailable
it("a reconnection started while the vault cannot be reached is refused with provider_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await connectNotion(app, deps, owner.session);
  const withoutVault = createApp({
    ...deps,
    connectionCredentials: createVaultConnectionCredentials({ url: await closedPort(), token: "token" }),
  });
  // Signed in already: the real fetch from here on, so the call goes to the closed port as in production.
  deps.oauth.restore();

  const body = await expectJson(await startReconnect(withoutVault, owner.session, connectionId), 503, Problem);

  expect(body.code).toBe("provider_unavailable");
});

// fails if: the vault or the Connectors that cannot be reached during a reconnection answer 500 instead of sending
// the browser back to the web with provider_unavailable (#281: the vault's transport failure)
it("a reconnection while the vault or the Connectors cannot be reached goes back to the web with provider_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const connectionId = await connectNotion(app, deps, owner.session);
  const approved = async () =>
    deps.connectionCredentials.approve(
      (await expectJson(await startReconnect(app, owner.session, connectionId), 200, StartConnectionResponse))
        .authorizationUrl,
      acmeWiki,
    );
  const vaultBack = await approved();
  const connectorsBack = await approved();
  const withoutVault = createApp({
    ...deps,
    connectionCredentials: createVaultConnectionCredentials({ url: await closedPort(), token: "token" }),
  });
  const withoutConnectors = createApp({
    ...deps,
    librarySources: createConnectorsLibrarySources({ url: await closedPort(), token: "token" }),
  });

  // Signed in already: the real fetch from here on, so the calls go to the closed ports as in production.
  deps.oauth.restore();

  expect(landing(await callback(withoutVault, owner.session, vaultBack))).toEqual({ error: "provider_unavailable" });
  expect(landing(await callback(withoutConnectors, owner.session, connectorsBack))).toEqual({
    error: "provider_unavailable",
  });
});
