import { and, eq, like } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { auditEntry, listToolAccountEntries, removeFromWorkspace } from "../rooms/index.ts";
import {
  changeToolAudience,
  completeToolOAuth,
  createCollection,
  disconnectOwnToolAccount,
  getTool,
  grantAccess,
  listOwnToolAccountViews,
  retireTool,
  revokeAccess,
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

function withServer(clock?: { now: () => Date }) {
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, TOKEN, [OPERATION]);
  return makeTestDeps({ toolServer, ...(clock && { clock }) });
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

/** The vault has created this attempt's credential, but its answer has not reached the caller yet. */
function holdPersonalAnswer(deps: TestDeps) {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const vault = deps.connectionCredentials;
  const connectionCredentials = new Proxy(vault, {
    get(target, key) {
      if (key === "mcpConnect") {
        return async (input: Parameters<typeof vault.mcpConnect>[0]) => {
          const answer = await target.mcpConnect(input);
          arrived.resolve();
          await released.promise;
          return answer;
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { deps: { ...deps, connectionCredentials }, arrived: arrived.promise, release: released.resolve };
}

// fails if: losing the Tool's current audience during the vault exchange still records an account or keeps its credential
it("a member who loses the Tool's audience before the vault answers cannot finish connecting", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Wiki", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Private", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const held = holdPersonalAnswer(deps);
  const completion = completeToolOAuth(
    held.deps,
    member.auth,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine"),
  );
  try {
    await held.arrived;
    expect(ownCredentials(deps, member.auth.userId)).toHaveLength(1);
    const changed = await changeToolAudience(deps, owner.auth, { toolId, audienceCollectionId: collection.value.id });
    expect(changed.ok).toBe(true);
    expect(await listOwnToolAccountViews(deps, member.auth)).toEqual({ ok: true, value: [] });
  } finally {
    held.release();
    await completion;
  }

  expect(await completion).toEqual({ ok: false, error: { code: "tool_not_found", ownAccount: true } });
  expect(await listOwnToolAccountViews(deps, member.auth)).toEqual({ ok: true, value: [] });
  expect(ownCredentials(deps, member.auth.userId)).toEqual([]);
  expect(await accountEntries(deps, owner.auth, toolId)).toEqual([]);
});

// fails if: a grant revocation commits while persistence is blocked, but the account still connects using the old grant
it("a grant revocation and the final account persistence serialize with the access decision", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Wiki", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Engineering", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect(
    (await grantAccess(deps, owner.auth, { collectionId: collection.value.id, userId: member.auth.userId })).ok,
  ).toBe(true);
  const toolId = await installed(deps, owner.auth, "personal", collection.value.id);
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine");
  const holder = await deps.db.$client.connect();
  let completion: ReturnType<typeof completeToolOAuth> | undefined;
  let withdrawal: ReturnType<typeof revokeAccess> | undefined;
  let revoked = false;
  let revokedBeforePersistence = false;
  try {
    await holder.query("begin");
    // SELECTs pass; the final write waits after authorization so the test can observe a revocation in that interval.
    await holder.query("lock table tool_account in share mode");
    completion = (await startAndWait(1, () => completeToolOAuth(deps, member.auth, back))).pending;
    const { rows } = await deps.db.$client.query<{ query: string }>(
      "select query from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    expect(rows.some((row) => /update "tool_account"/i.test(row.query))).toBe(true);
    withdrawal = (
      await startAndWait(2, async () => {
        const result = await revokeAccess(deps, owner.auth, {
          collectionId: collection.value.id,
          userId: member.auth.userId,
        });
        revoked = true;
        return result;
      })
    ).pending;
    // startAndWait observes either the completed revocation or a second lock waiter, never a scheduling delay.
    revokedBeforePersistence = revoked;
  } finally {
    await holder.query("commit");
    holder.release();
    await Promise.all([completion, withdrawal]);
  }

  expect(await withdrawal).toEqual({ ok: true, value: { revoked: true, suspended: 0 } });
  expect(await startOwnToolAccount(deps, member.auth, { toolId })).toEqual({
    ok: false,
    error: { code: "tool_not_found" },
  });
  // Either the revocation wins and nothing connects, or the authorization holds access until its commit.
  expect(await completion).toEqual(
    revokedBeforePersistence
      ? { ok: false, error: { code: "tool_not_found", ownAccount: true } }
      : { ok: true, value: { toolId, reconnected: false, ownAccount: true } },
  );
  expect(ownCredentials(deps, member.auth.userId)).toHaveLength(revokedBeforePersistence ? 0 : 1);
  const accounts = await listOwnToolAccountViews(deps, member.auth);
  expect(accounts.ok && accounts.value.some((each) => each.toolId === toolId && each.connectedAt !== null)).toBe(
    !revokedBeforePersistence,
  );
  expect((await accountEntries(deps, owner.auth, toolId)).map((each) => each.type)).toEqual(
    revokedBeforePersistence ? [] : ["tool.account_connected"],
  );
});

// fails if: the final check rejects a permitted workspace, granted member or Owner, or ignores a retired Tool/revoked grant
it.each([
  ["workspace", true, 1],
  ["granted member", true, 1],
  ["Owner", true, 1],
  ["revoked grant", false, 0],
  ["retired Tool", false, 0],
  ["removed member", false, 0],
] as const)("the vault's delayed answer respects the current %s access", async (mode, allowed, kept) => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const person = mode === "Owner" ? owner.auth : member.auth;
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Wiki", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Engineering", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect(
    (await grantAccess(deps, owner.auth, { collectionId: collection.value.id, userId: member.auth.userId })).ok,
  ).toBe(true);
  const toolId = await installed(deps, owner.auth, "personal", mode === "revoked grant" ? collection.value.id : null);
  const started = await startOwnToolAccount(deps, person, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const held = holdPersonalAnswer(deps);
  const completion = completeToolOAuth(
    held.deps,
    person,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine"),
  );
  try {
    await held.arrived;
    if (mode === "granted member" || mode === "Owner") {
      expect(
        (await changeToolAudience(deps, owner.auth, { toolId, audienceCollectionId: collection.value.id })).ok,
      ).toBe(true);
    }
    if (mode === "revoked grant") {
      expect(
        (await revokeAccess(deps, owner.auth, { collectionId: collection.value.id, userId: member.auth.userId })).ok,
      ).toBe(true);
    }
    if (mode === "retired Tool") expect((await retireTool(deps, owner.auth, { toolId })).ok).toBe(true);
    if (mode === "removed member") {
      expect((await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId })).ok).toBe(true);
    }
  } finally {
    held.release();
    await completion;
  }
  expect(await completion).toEqual(
    allowed
      ? { ok: true, value: { toolId, reconnected: false, ownAccount: true } }
      : { ok: false, error: { code: "tool_not_found", ownAccount: true } },
  );
  const listed = await listOwnToolAccountViews(deps, person);
  expect(listed.ok && listed.value.some((each) => each.toolId === toolId && each.connectedAt !== null)).toBe(allowed);
  expect(ownCredentials(deps, person.userId)).toHaveLength(kept);
  expect((await accountEntries(deps, owner.auth, toolId)).map((each) => each.type)).toEqual(
    allowed ? ["tool.account_connected"] : [],
  );
});

// fails if: another workspace consumes a personal OAuth state or registers an account with it
it("a personal OAuth return from another workspace changes neither workspace's accounts", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const other = await ownerOfNewWorkspace(deps, tess, "Globex");
  const outsider = await personIn(deps, other.auth.workspaceId, caio, "member");
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "mine");

  expect(await completeToolOAuth(deps, outsider.auth, back)).toEqual({
    ok: false,
    error: { code: "oauth_state_invalid", ownAccount: true },
  });
  expect(ownCredentials(deps, member.auth.userId)).toEqual([]);
  expect(await listOwnToolAccountViews(deps, outsider.auth)).toEqual({ ok: true, value: [] });
  expect(await completeToolOAuth(deps, member.auth, back)).toEqual({
    ok: true,
    value: { toolId, reconnected: false, ownAccount: true },
  });
});

// fails if: denying a delayed attempt retires a successor or another workspace's account, or records the stale answer
it("a denied old answer preserves the successor and an account in another workspace", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const other = await ownerOfNewWorkspace(deps, tess, "Globex");
  const otherToolId = await installed(deps, other.auth, "personal");
  expect((await connectOwn(deps, other.auth, otherToolId)).ok).toBe(true);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Wiki", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Private", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const held = holdPersonalAnswer(deps);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "old-attempt-token");
  const completion = completeToolOAuth(held.deps, member.auth, back);
  let preserved: typeof deps.connectionCredentials.credentials = [];
  let entries: Awaited<ReturnType<typeof accountEntries>> = [];
  try {
    await held.arrived;
    const attempt = ownCredentials(deps, member.auth.userId).find(
      (each) => each.workspaceId === owner.auth.workspaceId,
    );
    if (!attempt) throw new Error("The held attempt has no credential");
    // ADR-0078: reconnecting the Tool retires A before B can exist; the vault's uniqueness is never bypassed.
    const reconnect = await startToolReconnection(deps, owner.auth, { toolId });
    if (!reconnect.ok) throw new Error(reconnect.error.code);
    expect(
      (
        await completeToolOAuth(
          deps,
          owner.auth,
          deps.connectionCredentials.approveMcp(reconnect.value.authorizationUrl, TOKEN),
        )
      ).ok,
    ).toBe(true);
    expect(deps.connectionCredentials.credentials.some((each) => each.id === attempt.id)).toBe(false);
    expect((await connectOwn(deps, member.auth, toolId)).ok).toBe(true);
    preserved = [...deps.connectionCredentials.credentials];
    expect(preserved.filter((each) => each.userId !== null)).toHaveLength(2);
    entries = await accountEntries(deps, owner.auth, toolId);
    expect(entries).toEqual([{ type: "tool.account_connected", actorId: member.auth.userId, subjectId: null }]);
    expect((await changeToolAudience(deps, owner.auth, { toolId, audienceCollectionId: collection.value.id })).ok).toBe(
      true,
    );
    deps.logger.lines.length = 0;
  } finally {
    held.release();
    await completion;
  }

  expect(await completion).toEqual({ ok: false, error: { code: "tool_not_found", ownAccount: true } });
  expect(deps.connectionCredentials.credentials).toEqual(preserved);
  expect(await accountEntries(deps, owner.auth, toolId)).toEqual(entries);
  const local = await listOwnToolAccountViews(deps, member.auth);
  const foreign = await listOwnToolAccountViews(deps, other.auth);
  expect(local.ok && local.value.map((each) => [each.toolId, each.connectedAt !== null])).toEqual([[toolId, true]]);
  expect(foreign.ok && foreign.value.map((each) => [each.toolId, each.connectedAt !== null])).toEqual([
    [otherToolId, true],
  ]);
  const logged = JSON.stringify(deps.logger.lines);
  for (const hidden of [
    "old-attempt-token",
    TOKEN,
    back.state,
    back.code,
    collection.value.id,
    "Private",
    bea.email,
    SERVER,
  ]) {
    expect(logged).not.toContain(hidden);
  }
});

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

/** #685: the audit entries about the personal accounts on the Tool, as who did what about whom. */
const accountEntries = async (deps: TestDeps, auth: AuthContext, toolId: string) =>
  (await listToolAccountEntries(deps.db, auth, toolId)).map(({ type, actorId, subjectId }) => ({
    type,
    actorId,
    subjectId,
  }));

// fails if: connecting or disconnecting one's own account leaves no audit entry, or one that names someone else (#685,
// ADR-0078)
it("connecting and disconnecting one's own account each write an audit entry of who, on which Tool", async () => {
  // A second between the actions: the entries are in the order they happened, which one instant does not tell.
  let now = new Date("2026-01-01T00:00:00.000Z");
  const later = () => {
    now = new Date(now.getTime() + 1_000);
  };
  const deps = withServer({ now: () => now });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");

  await connectOwn(deps, member.auth, toolId);
  later();
  await connectOwn(deps, member.auth, toolId);
  later();
  await disconnectOwnToolAccount(deps, member.auth, { toolId });

  const bea_ = member.auth.userId;
  expect(await accountEntries(deps, owner.auth, toolId)).toEqual([
    { type: "tool.account_connected", actorId: bea_, subjectId: null },
    { type: "tool.account_connected", actorId: bea_, subjectId: null },
    { type: "tool.account_disconnected", actorId: bea_, subjectId: null },
  ]);
});

// fails if: the Owner's reconnection takes the personal accounts without an audit entry for each person who lost one,
// or writes one for a person who had none (#685)
it("the Owner reconnecting a personal Tool writes a withdrawal for each person whose account it took", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const bea_ = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const caio_ = await personIn(deps, owner.auth.workspaceId, caio, "member");
  await personIn(deps, owner.auth.workspaceId, { ...caio, subject: "google-dora", email: "dora@acme.test" }, "member");
  await connectOwn(deps, bea_.auth, toolId);
  await connectOwn(deps, caio_.auth, toolId);
  const started = await startToolReconnection(deps, owner.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);

  await completeToolOAuth(
    deps,
    owner.auth,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, TOKEN),
  );

  const withdrawals = (await accountEntries(deps, owner.auth, toolId)).filter(
    (entry) => entry.type === "tool.account_withdrawn",
  );
  expect(withdrawals).toHaveLength(2);
  expect(withdrawals.map((entry) => entry.actorId)).toEqual([owner.auth.userId, owner.auth.userId]);
  expect(withdrawals.map((entry) => entry.subjectId).sort()).toEqual([bea_.auth.userId, caio_.auth.userId].sort());
});

// fails if: a new authorization that failed after the account before was retired leaves the account connected in the
// audit, though the person has none (#685)
it("a failed new authorization after the account before was retired is audited as a disconnection", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = withServer({ now: () => now });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  await connectOwn(deps, member.auth, toolId);
  now = new Date(now.getTime() + 1_000);
  const started = await startOwnToolAccount(deps, member.auth, { toolId });
  if (!started.ok) throw new Error(started.error.code);
  const state = new URL(started.value.authorizationUrl).searchParams.get("state") ?? "";

  await completeToolOAuth(deps, member.auth, { state, code: "a-code-the-server-refuses" });

  expect((await accountEntries(deps, owner.auth, toolId)).map((entry) => entry.type)).toEqual([
    "tool.account_connected",
    "tool.account_disconnected",
  ]);
});

// fails if: an audit entry about a personal account keeps the person's account, email or token, or the credential's id
// (#685, ADR-0078)
it("the audit entries about personal accounts keep ids only: no account, email, token nor credential", async () => {
  const deps = withServer();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await installed(deps, owner.auth, "personal");
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  await connectOwn(deps, member.auth, toolId);
  const credentialIds = ownCredentials(deps, member.auth.userId).map((each) => each.id);
  await disconnectOwnToolAccount(deps, member.auth, { toolId });

  // The rows whole, every column, as the database keeps them: not what a reader chooses to return.
  const rows = await deps.db
    .select()
    .from(auditEntry)
    .where(and(eq(auditEntry.workspaceId, owner.auth.workspaceId), like(auditEntry.type, "tool.account_%")));
  const stored = JSON.stringify(rows);

  expect(rows).toHaveLength(2);
  expect(stored).toContain(toolId);
  for (const secret of [bea.email, ada.email, TOKEN, "mine", ...credentialIds]) expect(stored).not.toContain(secret);
});
