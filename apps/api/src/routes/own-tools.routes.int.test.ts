import {
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  OwnToolAccountListResponse,
  StartConnectionResponse,
  ToolResponse,
  toPublicId,
  WorkspaceResponse,
} from "@agora/contracts";
import { beginGeneration, changeRunState, createMcpToolServer, queueRuns, requestApproval } from "@agora/domain";
import {
  type FakeLinearMcpServer,
  giveAtlasTools,
  makeTestDeps,
  memberOfRoom,
  roomWithAgent,
  signIn,
  startFakeLinearMcpServer,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #624 (ADR-0078): a person's own account on a personal Tool through the API, with the real MCP client against a fake
// Linear on the network; the vault and the authorization server are faked in memory.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const caio = { subject: "google-caio", email: "caio@acme.test", name: "Caio" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
const TOKEN = "oauth-shared-token";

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

/** The browser comes back from the authorization server: where the API sends it. */
async function comeBack(app: App, session: Headers, back: { state: string; code: string }) {
  const res = await app.request(`/library/tools/oauth/callback?${new URLSearchParams(back)}`, { headers: session });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location") ?? "");
}

/** The Owner installs Linear by OAuth with personal accounts. */
async function personalTool(app: App, deps: TestDeps, owner: Headers, url: string) {
  const body = { name: "Linear", serverUrl: url, audience: null, accountMode: "personal" };
  const started = await expectJson(
    await send(app, owner, "POST", "/library/tools/oauth/start", body),
    200,
    StartConnectionResponse,
  );
  const location = await comeBack(app, owner, deps.connectionCredentials.approveMcp(started.authorizationUrl, TOKEN));
  return location.searchParams.get("connected") ?? "";
}

const ownTools = async (app: App, session: Headers) =>
  (await expectJson(await app.request("/me/tools", { headers: session }), 200, OwnToolAccountListResponse)).tools;

// fails if: a member does not connect their own account and come back to it, the Owner sees more than how many, or
// someone else, the Owner or a person of another workspace included, connects to or disconnects it
it("a member connects their own account and only they disconnect it; others get 404 and see nothing of it", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const beaSession = await memberOf(app, deps, owner, bea);
  const caioSession = await memberOf(app, deps, owner, caio);
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const toolId = await personalTool(app, deps, owner, linear.url);

  const started = await expectJson(
    await send(app, beaSession, "POST", `/me/tools/${toolId}/connect`),
    200,
    StartConnectionResponse,
  );
  const location = await comeBack(
    app,
    beaSession,
    deps.connectionCredentials.approveMcp(started.authorizationUrl, "bea"),
  );

  expect(`${location.origin}${location.pathname}`).toBe("http://web.test/accounts");
  expect([...location.searchParams.keys()]).toEqual(["connected"]);
  expect(location.searchParams.get("connected")).toBe(toolId);
  expect((await ownTools(app, beaSession)).map((each) => [each.toolId, each.connectedAt !== null])).toEqual([
    [toolId, true],
  ]);
  expect((await ownTools(app, caioSession)).map((each) => [each.toolId, each.connectedAt])).toEqual([[toolId, null]]);
  expect(await ownTools(app, outsider)).toEqual([]);
  const tool = await expectJson(await app.request(`/library/tools/${toolId}`, { headers: owner }), 200, ToolResponse);
  expect([tool.accountMode, tool.connectedAccounts]).toEqual(["personal", 1]);
  for (const session of [owner, caioSession, outsider]) {
    expect((await send(app, session, "DELETE", `/me/tools/${toolId}/account`)).status).toBe(404);
  }
  expect((await send(app, outsider, "POST", `/me/tools/${toolId}/connect`)).status).toBe(404);
  expect((await send(app, beaSession, "DELETE", `/me/tools/${toolId}/account`)).status).toBe(204);
  expect((await ownTools(app, beaSession)).map((each) => each.connectedAt)).toEqual([null]);
});

// fails if: a member's return with a state that is not theirs, or not valid, lands on the Owner's Tools, which they
// cannot open (#624 review, N5)
it("a member's return with an invalid state lands on their accounts, and the Owner's on the Tools", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, bea);

  const asMember = await comeBack(app, member, { state: "not-a-state", code: "x" });
  const asOwner = await comeBack(app, owner, { state: "not-a-state", code: "x" });

  expect([asMember.pathname, asMember.searchParams.get("error")]).toEqual(["/accounts", "oauth_state_invalid"]);
  expect([asOwner.pathname, asOwner.searchParams.get("error")]).toEqual(["/library/tools", "oauth_state_invalid"]);
});

// fails if: a person coming back from connecting their own account does not let the run that waits for it go on (#626)
it("connecting one's own account tells the run that waits for it to go on", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: createMcpToolServer({ allowedHosts: [linear.host] }) });
  const app = createApp(deps);
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const publicToolId = await personalTool(app, deps, await signIn(deps, "google", ada), linear.url);
  const toolId = fromPublicId("tool", publicToolId);
  if (!toolId) throw new Error("no Tool");
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const [run] = await queueRuns(deps, member, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, member, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, member, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const asked = await requestApproval(deps, member, {
    runId: run.runId,
    park: 1,
    permissionsVersion: begun.value.permissionsVersion,
    action: { toolId, toolName: "Linear", operation: "list_issues", args: {}, needsAccount: true },
    ttlMs: 60_000,
  });
  if (!asked.ok || asked.value.kind !== "requested") throw new Error("nothing was requested");
  const beaSession = await signIn(deps, "google", bea);

  const started = await expectJson(
    await send(app, beaSession, "POST", `/me/tools/${publicToolId}/connect`),
    200,
    StartConnectionResponse,
  );
  const location = await comeBack(
    app,
    beaSession,
    deps.connectionCredentials.approveMcp(started.authorizationUrl, "bea"),
  );

  expect(deps.runLauncher.decisions).toEqual([{ runId: run.runId, approvalId: asked.value.approvalId }]);
  // My accounts points back at the Room where the run goes on (#626 review, N1).
  expect([location.searchParams.get("resumedRoom"), location.searchParams.get("resumedAgent")]).toEqual([
    toPublicId("room", roomId),
    toPublicId("agent", agentId),
  ]);
});
