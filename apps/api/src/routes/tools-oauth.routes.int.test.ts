import {
  InviteSentResponse,
  MeResponse,
  Problem,
  StartConnectionResponse,
  ToolCatalogResponse,
  ToolResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { createMcpToolServer } from "@agora/domain";
import { type FakeLinearMcpServer, makeTestDeps, signIn, startFakeLinearMcpServer } from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #642 (ADR-0077): an Owner connects a Tool by the OAuth of its MCP server through the API, with the real MCP client
// against a fake Linear on the network; the vault and the authorization server are faked in memory, and the Run
// Worker's listing runs in this process.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
// The canary (ADR-0014): a token nothing but the vault and the server may ever see.
const TOKEN = "oauth-zzcanary-token-9b1c";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
  return { deps, app: createApp(deps), linear };
}

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

const startBody = (url: string) => ({ name: "Linear", serverUrl: url, audience: null });

/** The browser comes back from the authorization server with what it gave: where the API sends it next. */
async function comeBack(app: App, session: Headers, back: { state: string; code?: string }) {
  const res = await app.request(`/library/tools/oauth/callback?${new URLSearchParams(back)}`, { headers: session });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location") ?? "");
}

/** The Owner starts, authorizes as the server grants `TOKEN`, and comes back: the Tool created. */
async function connectedTool(app: App, deps: TestDeps, owner: Headers, url: string) {
  const started = await expectJson(
    await send(app, owner, "POST", "/library/tools/oauth/start", startBody(url)),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approveMcp(started.authorizationUrl, TOKEN);
  const location = await comeBack(app, owner, back);
  return { location, back, toolId: location.searchParams.get("connected") ?? "" };
}

// fails if: the return does not create the Tool, sends the browser elsewhere, or the answer lacks how it connected
it("an Owner starts, authorizes and comes back to the page of Tools, with the Tool and its operations", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");

  const { location, back, toolId } = await connectedTool(app, deps, owner, linear.url);

  expect(`${location.origin}${location.pathname}`).toBe("http://web.test/library/tools");
  const tool = await expectJson(await app.request(`/library/tools/${toolId}`, { headers: owner }), 200, ToolResponse);
  expect([tool.authMethod, tool.needsReconnecting]).toEqual(["oauth", false]);
  expect(tool.operations.map((each) => each.name)).toEqual(["create_issue", "get_issue", "list_issues"]);
  // ADR-0014: neither the token, the code nor the state reach a line of the log.
  const logged = JSON.stringify(deps.logger.lines);
  for (const secret of [TOKEN, back.code, back.state]) expect(logged.includes(secret)).toBe(false);
});

// fails if: a member, or an Owner of another workspace, starts, completes or reconnects a Tool's OAuth
it("a member and an Owner of another workspace get 404 and complete nothing; the Owner still reconnects", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const { toolId } = await connectedTool(app, deps, owner, linear.url);
  const reconnecting = await expectJson(
    await send(app, owner, "POST", `/library/tools/${toolId}/reconnect`, undefined),
    200,
    StartConnectionResponse,
  );
  const back = deps.connectionCredentials.approveMcp(reconnecting.authorizationUrl, TOKEN);

  // Tess is an Owner of her own workspace: only Ada's Tool is not hers.
  const refused = [
    [member, "/library/tools/oauth/start", startBody(linear.url)],
    [member, `/library/tools/${toolId}/reconnect`, undefined],
    [outsider, `/library/tools/${toolId}/reconnect`, undefined],
  ] as const;
  for (const [session, path, body] of refused) {
    const res = await send(app, session, "POST", path, body);
    expect([path, res.status, (await Problem.parseAsync(await res.json())).code]).toEqual([path, 404, "not_found"]);
  }
  for (const session of [member, outsider]) {
    // The Owner's state, brought back in another person's session, is not theirs to take.
    expect((await comeBack(app, session, back)).searchParams.get("error")).toBe("oauth_state_invalid");
  }

  const location = await comeBack(app, owner, back);
  expect(location.searchParams.get("reconnected")).toBe(toolId);
});

// fails if: a server signing in at another issuer than the catalog's client gets a 500 instead of a refusal (#622)
it("a server whose sign-in is not the catalog's gets 422 tool_server_refused, with what to do", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const client = {
    clientId: "agora-linear",
    clientSecret: null,
    tokenEndpointAuthMethod: "none" as const,
    issuer: "https://auth.linear.test",
  };
  const deps = makeTestDeps({
    toolServer: createMcpToolServer({ allowedHosts: [linear.host] }),
    toolCatalogClients: [{ serverUrl: linear.url, client }],
  });
  deps.connectionCredentials.mcpIssuer = "https://auth.elsewhere.test";
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const refused = await expectJson(
    await send(app, owner, "POST", "/library/tools/oauth/start", startBody(linear.url)),
    422,
    Problem,
  );

  expect([refused.code, refused.detail]).toEqual([
    "tool_server_refused",
    "This server signs in somewhere else than the catalog says. Check the address, or connect it with an API key.",
  ]);
});

// fails if: the catalog leaves the Owner's routes, or does not say which server is installed (#623)
it("the catalog answers the Owner with its servers, none installed yet, and a member gets 404", async () => {
  const { deps, app } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);

  const catalog = await expectJson(
    await app.request("/library/tools/catalog", { headers: owner }),
    200,
    ToolCatalogResponse,
  );
  const refused = await app.request("/library/tools/catalog", { headers: member });

  expect(catalog.items.map((item) => item.name).slice(0, 3)).toEqual(["Linear", "GitHub", "Notion"]);
  expect(catalog.items.every((item) => item.tool === null)).toBe(true);
  expect(refused.status).toBe(404);
});
