import { createServer } from "node:http";
import {
  ConnectionErrorCode,
  ConnectionListResponse,
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  Problem,
  StartConnectionResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { createVaultConnectionCredentials } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #247: an Owner connects Notion or Google Drive by OAuth, through the API, with the vault and the providers faked.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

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

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await sendJson(app, owner, "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await sendJson(app, session, "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session };
}

const start = async (app: App, session: Headers, provider: "notion" | "google_drive") =>
  (
    await expectJson(
      await sendJson(app, session, "/library/connections/start", { provider }),
      200,
      StartConnectionResponse,
    )
  ).authorizationUrl;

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

// fails if: the return route lets a person finish the flow another person started
it("a return with the state of another person is refused, back in the web with the code, and creates nothing", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const other = await memberOf(app, deps, owner.session, grace);
  const back = deps.connectionCredentials.approve(await start(app, owner.session, "notion"), {
    id: "notion-ws-1",
    name: "Acme wiki",
    email: null,
  });

  const returned = landing(await callback(app, other.session, back));

  expect(returned).toEqual({ error: "oauth_state_invalid" });
  expect(ConnectionErrorCode.parse(returned.error)).toBe("oauth_state_invalid");
  expect(deps.connectionCredentials.credentials).toEqual([]);
  const listed = await expectJson(
    await app.request("/library/connections", { headers: owner.session }),
    200,
    ConnectionListResponse,
  );
  expect(listed.connections).toEqual([]);
});

// fails if: the round trip through the provider does not leave a Connection of each source, with who, when and account
it("an Owner starts, authorizes and comes back with a Connection of Notion and one of Google Drive", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const notionUrl = await start(app, owner.session, "notion");
  const notion = landing(
    await callback(
      app,
      owner.session,
      deps.connectionCredentials.approve(notionUrl, { id: "notion-ws-1", name: "Acme wiki", email: null }),
    ),
  );
  const driveUrl = await start(app, owner.session, "google_drive");
  const drive = landing(
    await callback(
      app,
      owner.session,
      deps.connectionCredentials.approve(driveUrl, {
        id: "permission-1",
        name: "Agora admin",
        email: "agora-admin@acme.test",
      }),
    ),
  );
  const listed = await expectJson(
    await app.request("/library/connections", { headers: owner.session }),
    200,
    ConnectionListResponse,
  );

  expect(new URL(notionUrl).searchParams.get("redirect_uri")).toBe("http://web.test/api/library/connections/callback");
  expect(listed.connections.map((each) => each.id).sort()).toEqual([notion.connected, drive.connected].sort());
  const byKind = [...listed.connections].sort((a, b) => b.kind.localeCompare(a.kind));
  expect(byKind.map(({ id: _id, connectedBy, ...rest }) => ({ ...rest, by: connectedBy.name }))).toEqual([
    {
      kind: "notion",
      name: "Notion",
      state: "authorized",
      by: "Ada",
      connectedAt: "2026-01-01T00:00:00.000Z",
      account: { id: "notion-ws-1", name: "Acme wiki", email: null },
    },
    {
      kind: "google_drive",
      name: "Google Drive",
      state: "authorized",
      by: "Ada",
      connectedAt: "2026-01-01T00:00:00.000Z",
      account: { id: "permission-1", name: "Agora admin", email: "agora-admin@acme.test" },
    },
  ]);
});

// fails if: a member starts the flow or lists the Connections, or the refusal is not a permission error
it("a member cannot start the flow nor list the Connections: refused with forbidden", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);

  const started = await expectJson(
    await sendJson(app, member.session, "/library/connections/start", { provider: "google_drive" }),
    403,
    Problem,
  );
  const listed = await expectJson(await app.request("/library/connections", { headers: member.session }), 403, Problem);

  expect([started.code, listed.code]).toEqual(["forbidden", "forbidden"]);
});

// fails if: a refusal at the provider or a return without a state creates something or leaves no code for the web
it("a refusal at the provider and a return without a state go back to the web with their code", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const denied = landing(
    await callback(app, owner.session, deps.connectionCredentials.deny(await start(app, owner.session, "notion"))),
  );
  const stateless = landing(await callback(app, owner.session, { code: "a-code" }));

  expect([denied, stateless]).toEqual([{ error: "oauth_denied" }, { error: "oauth_state_invalid" }]);
  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: the state or the code of the return reaches a log line of the API
it("neither the state nor the code reach the API's logs", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const back = deps.connectionCredentials.approve(await start(app, owner.session, "google_drive"), {
    id: "permission-1",
    name: null,
    email: "agora-admin@acme.test",
  });
  const code = "code" in back ? back.code : "";

  landing(await callback(app, owner.session, back));
  landing(await callback(app, owner.session, { state: back.state, code: `${code}-again` }));

  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).toContain("connection returned");
  expect([logged.includes(back.state), logged.includes(code)]).toEqual([false, false]);
});

// fails if: a vault that cannot be reached during the return answers 500 instead of sending the browser back with a code
it("a return while the vault cannot be reached goes back to the web with provider_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const back = deps.connectionCredentials.approve(await start(app, owner.session, "notion"), {
    id: "notion-ws-1",
    name: "Acme wiki",
    email: null,
  });
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port");
  const unreachable = createVaultConnectionCredentials({ url: `http://127.0.0.1:${address.port}`, token: "token" });
  const withoutVault = createApp({ ...deps, connectionCredentials: unreachable });

  // Signed in already: the real fetch from here on, so the call goes to the closed port as in production.
  deps.oauth.restore();

  const returned = landing(await callback(withoutVault, owner.session, back));

  expect(returned).toEqual({ error: "provider_unavailable" });
  const listed = await expectJson(
    await app.request("/library/connections", { headers: owner.session }),
    200,
    ConnectionListResponse,
  );
  expect(listed.connections).toEqual([]);
});
