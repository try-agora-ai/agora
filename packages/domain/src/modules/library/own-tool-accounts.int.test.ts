import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import {
  completeToolOAuth,
  createCollection,
  disconnectOwnToolAccount,
  getTool,
  listOwnToolAccountViews,
  retireTool,
  startOwnToolAccount,
  startToolOAuth,
  startToolReconnection,
} from "./index.ts";

// #624 (ADR-0078): a member's own account on a personal Tool, against the vault faked in memory, which keeps one
// credential per person on the Tool's Connection, and the Tool's server faked in memory.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const caio = { subject: "google-caio", email: "caio@acme.test", name: "Caio" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
const SERVER = "https://mcp.github.test/mcp";
const TOKEN = "oauth-access-token";
const OPERATION = { name: "search", description: null, inputSchema: { type: "object" }, readOnlyHint: true };

function withServer() {
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, TOKEN, [OPERATION]);
  return makeTestDeps({ toolServer });
}

type TestDeps = ReturnType<typeof withServer>;

/** The Owner installs a Tool by OAuth, as `accountMode`, for the workspace or a Collection. */
async function installed(
  deps: TestDeps,
  owner: AuthContext,
  accountMode: "shared" | "personal",
  audienceCollectionId: string | null = null,
) {
  const started = await startToolOAuth(deps, owner, {
    name: "GitHub",
    serverUrl: SERVER,
    audienceCollectionId,
    accountMode,
  });
  if (!started.ok) throw new Error(started.error.code);
  const completed = await completeToolOAuth(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, TOKEN),
  );
  if (!completed.ok) throw new Error(completed.error.code);
  return completed.value.toolId;
}

/** `person` connects their own account on the Tool: the return of their authorization. */
async function connectOwn(deps: TestDeps, person: AuthContext, toolId: string) {
  const started = await startOwnToolAccount(deps, person, { toolId });
  if (!started.ok) return started;
  return completeToolOAuth(deps, person, deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine"));
}

const ownCredentials = (deps: TestDeps, userId: string) =>
  deps.connectionCredentials.credentials.filter((each) => each.userId === userId);

// fails if: a member does not connect their own account with the workspace's client, the Owner sees who connected, or
// another member, the Owner included, disconnects it
it("a member connects their own account; the Owner sees only how many, and neither they nor another member touch it", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const bea_ = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const caio_ = await personIn(deps, owner.auth.workspaceId, caio, "member");

  const connected = await connectOwn(deps, bea_.auth, toolId);
  const byOwner = await disconnectOwnToolAccount(deps, owner.auth, { toolId });
  const byCaio = await disconnectOwnToolAccount(deps, caio_.auth, { toolId });

  expect(connected).toEqual({ ok: true, value: { toolId, reconnected: false, ownAccount: true } });
  expect([byOwner, byCaio]).toEqual([
    { ok: false, error: { code: "tool_not_found" } },
    { ok: false, error: { code: "tool_not_found" } },
  ]);
  const seen = await getTool(deps, owner.auth, { toolId });
  expect(seen.ok && [seen.value.accountMode, seen.value.connectedAccounts]).toEqual(["personal", 1]);
  const beas = await listOwnToolAccountViews(deps, bea_.auth);
  const caios = await listOwnToolAccountViews(deps, caio_.auth);
  expect(beas.ok && beas.value.map((each) => [each.toolId, each.connectedAt !== null])).toEqual([[toolId, true]]);
  expect(caios.ok && caios.value.map((each) => [each.toolId, each.connectedAt !== null])).toEqual([[toolId, false]]);
  // The client of the workspace's connection, a new authorization for the person (D3).
  expect(deps.connectionCredentials.mcpAuthorizations.map((each) => each.userId)).toEqual([null, bea_.auth.userId]);
  expect(ownCredentials(deps, bea_.auth.userId)).toHaveLength(1);
});

// fails if: a person of another workspace sees or connects to the Tool, or a shared Tool takes a personal account
it("a person of another workspace, and a shared Tool, get nothing", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const personal = await installed(deps, owner.auth, "personal");
  const shared = await installed(deps, owner.auth, "shared");
  const outsider = await ownerOfNewWorkspace(deps, tess, "Globex");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  const fromOutside = await startOwnToolAccount(deps, outsider.auth, { toolId: personal });
  const onShared = await startOwnToolAccount(deps, member.auth, { toolId: shared });
  const outsiders = await listOwnToolAccountViews(deps, outsider.auth);
  const members = await listOwnToolAccountViews(deps, member.auth);

  expect([fromOutside, onShared]).toEqual([
    { ok: false, error: { code: "tool_not_found" } },
    { ok: false, error: { code: "tool_not_found" } },
  ]);
  expect(outsiders).toEqual({ ok: true, value: [] });
  expect(members.ok && members.value.map((each) => each.toolId)).toEqual([personal]);
});

// fails if: a member outside the audience's Collection connects, or sees the Tool
it("a member who does not see the Collection of the audience neither sees nor connects the Tool", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Eng wiki", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Engineering", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  const toolId = await installed(deps, owner.auth, "personal", collection.value.id);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  const started = await startOwnToolAccount(deps, member.auth, { toolId });

  expect(started).toEqual({ ok: false, error: { code: "tool_not_found" } });
  expect(await listOwnToolAccountViews(deps, member.auth)).toEqual({ ok: true, value: [] });
});

// fails if: disconnecting leaves the person's credential in the vault, takes another's, or retiring the Tool leaves
// accounts on it
it("disconnecting retires only the person's credential, and retiring the Tool takes every account", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const bea_ = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const caio_ = await personIn(deps, owner.auth.workspaceId, caio, "member");
  await connectOwn(deps, bea_.auth, toolId);
  await connectOwn(deps, caio_.auth, toolId);

  const disconnected = await disconnectOwnToolAccount(deps, bea_.auth, { toolId });

  expect(disconnected).toEqual({ ok: true, value: undefined });
  expect([ownCredentials(deps, bea_.auth.userId).length, ownCredentials(deps, caio_.auth.userId).length]).toEqual([
    0, 1,
  ]);
  const beas = await listOwnToolAccountViews(deps, bea_.auth);
  expect(beas.ok && beas.value.map((each) => each.connectedAt)).toEqual([null]);
  const counted = await getTool(deps, owner.auth, { toolId });
  expect(counted.ok && counted.value.connectedAccounts).toBe(1);

  await retireTool(deps, owner.auth, { toolId });

  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await listOwnToolAccountViews(deps, caio_.auth)).toEqual({ ok: true, value: [] });
});

// fails if: connecting again keeps two credentials of the person, or counts them twice
it("connecting again replaces the person's account", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  await connectOwn(deps, member.auth, toolId);

  const again = await connectOwn(deps, member.auth, toolId);

  expect(again).toEqual({ ok: true, value: { toolId, reconnected: true, ownAccount: true } });
  expect(ownCredentials(deps, member.auth.userId)).toHaveLength(1);
  const counted = await getTool(deps, owner.auth, { toolId });
  expect(counted.ok && counted.value.connectedAccounts).toBe(1);
});

// fails if: the Owner's reconnection, which retires the workspace's credential and with it the personal ones in the
// vault, leaves the accounts counted and listed as connected
it("the Owner reconnecting a personal Tool asks each person to connect again", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  await connectOwn(deps, member.auth, toolId);
  const started = await startToolReconnection(deps, owner.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);

  const reconnected = await completeToolOAuth(
    deps,
    owner.auth,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, TOKEN),
  );

  expect(reconnected.ok).toBe(true);
  expect(ownCredentials(deps, member.auth.userId)).toEqual([]);
  const counted = await getTool(deps, owner.auth, { toolId });
  expect(counted.ok && counted.value.connectedAccounts).toBe(0);
  const listed = await listOwnToolAccountViews(deps, member.auth);
  expect(listed.ok && listed.value.map((each) => each.connectedAt)).toEqual([null]);
});

// fails if: a person whose new authorization failed after their account before was retired still shows connected, or
// is counted (#624 review, N1)
it("a new authorization that fails after the account before was retired leaves the person disconnected", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  await connectOwn(deps, member.auth, toolId);
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const state = new URL(started.value.authorizationUrl).searchParams.get("state") ?? "";

  const refused = await completeToolOAuth(deps, member.auth, { state, code: "a-code-the-server-refuses" });

  expect(refused).toEqual({ ok: false, error: { code: "oauth_code_refused", ownAccount: true } });
  expect(ownCredentials(deps, member.auth.userId)).toEqual([]);
  const listed = await listOwnToolAccountViews(deps, member.auth);
  expect(listed.ok && listed.value.map((each) => each.connectedAt)).toEqual([null]);
  const counted = await getTool(deps, owner.auth, { toolId });
  expect(counted.ok && counted.value.connectedAccounts).toBe(0);
});

// fails if: a person's own state is taken by another person, twice, or after its deadline; or the refusal of a member
// sends them to the Owner's Tools (#624 review, N4 and N5)
it("a person's own state is theirs, once and in time; the refusal names their accounts", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, TOKEN, [OPERATION]);
  const deps = makeTestDeps({ toolServer, clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const beas = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const caios = await personIn(deps, owner.auth.workspaceId, caio, "member");
  const start = async () => {
    const started = await startOwnToolAccount(deps, beas.auth, { toolId });
    if (!started.ok) throw new Error(started.error.code);
    return deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine");
  };
  const invalid = { ok: false, error: { code: "oauth_state_invalid", ownAccount: true } };

  const taken = await start();
  const byCaio = await completeToolOAuth(deps, caios.auth, taken);
  const once = await completeToolOAuth(deps, beas.auth, taken);
  const twice = await completeToolOAuth(deps, beas.auth, taken);
  const late = await start();
  now = new Date(now.getTime() + 11 * 60_000);
  const expired = await completeToolOAuth(deps, beas.auth, late);

  expect(byCaio).toEqual(invalid);
  expect(once.ok).toBe(true);
  expect(twice).toEqual(invalid);
  expect(expired).toEqual(invalid);
});
