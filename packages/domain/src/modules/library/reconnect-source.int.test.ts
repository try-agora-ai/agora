import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ConnectedAccount, OAuthProvider } from "../../ports/connection-credentials.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { completeConnection } from "./complete-connection.ts";
import { getConnectionSync } from "./connection-sync.ts";
import { listConnections } from "./list-connections.ts";
import { startConnection } from "./start-connection.ts";
import { startReconnection } from "./start-reconnection.ts";

// #255: an Owner reconnects a Connection whose credential stopped working, by the same OAuth flow as connecting
// (#247), with a state that names the Connection; the vault replaces the credential's tokens.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const acmeWiki = { id: "notion-ws-acme", name: "Acme wiki", email: "admin@acme.test" };
const otherWiki = { id: "notion-ws-other", name: "Other wiki", email: "admin@other.test" };
const adaAtGoogle = { id: "google-ada", name: "Ada", email: "agora-admin@acme.test" };
const graceAtGoogle = { id: "google-grace", name: "Grace", email: "grace@acme.test" };

type Deps = ReturnType<typeof makeTestDeps>;

/** An Owner connects `provider` as `account`: the Connection's id. */
async function connect(deps: Deps, auth: AuthContext, provider: OAuthProvider, account: ConnectedAccount) {
  const started = await startConnection(deps, auth, { provider });
  if (!started.ok) throw new Error(started.error.code);
  const connected = await completeConnection(
    deps,
    auth,
    deps.connectionCredentials.approve(started.value.authorizationUrl, account),
  );
  if (!connected.ok) throw new Error(connected.error.code);
  return connected.value.connectionId;
}

/** The person starts reconnecting `connectionId` and authorizes at the provider as `account`. */
async function reconnectAs(deps: Deps, auth: AuthContext, connectionId: string, account: ConnectedAccount) {
  const started = await startReconnection(deps, auth, { connectionId });
  if (!started.ok) throw new Error(started.error.code);
  return completeConnection(deps, auth, deps.connectionCredentials.approve(started.value.authorizationUrl, account));
}

// fails if: a reconnection of Notion with another Notion workspace is accepted, or changes the credential or the
// Connection on its way to the refusal
it("reconnecting Notion with an account of another Notion workspace is refused and keeps the credential", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connect(deps, owner.auth, "notion", acmeWiki);

  const result = await reconnectAs(deps, owner.auth, connectionId, otherWiki);

  expect(result).toEqual({
    ok: false,
    error: {
      code: "reconnect_other_workspace",
      reconnect: "notion",
      refused: { name: "Other wiki", email: "admin@other.test" },
    },
  });
  expect(
    deps.connectionCredentials.credentials.map(({ connectionId, account, status }) => ({
      connectionId,
      account,
      status,
    })),
  ).toEqual([{ connectionId, account: acmeWiki, status: "active" }]);
  const listed = await listConnections(deps, owner.auth);
  expect(listed.ok && listed.value.map(({ id, account }) => ({ id, account }))).toEqual([
    { id: connectionId, account: acmeWiki },
  ]);
});

/** What the fake vault keeps of each credential: never a token. */
const credentialsOf = (deps: Deps) =>
  deps.connectionCredentials.credentials.map(({ connectionId, account, status }) => ({
    connectionId,
    account,
    status,
  }));

/** The Connections as the Owner lists them: who connected each, when, and with which account. */
async function listed(deps: Deps, auth: AuthContext) {
  const result = await listConnections(deps, auth);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.map(({ id, connectedBy, connectedAt, account }) => ({
    id,
    by: connectedBy.name,
    at: connectedAt,
    account,
  }));
}

// fails if: a reconnection of Notion with its own workspace creates a Connection, keeps who connected it before, or
// does not tell the Connectors to resume its cycles
it("another Owner reconnects Notion with the same workspace: the credential is replaced, and the Connection says who and when", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "notion", acmeWiki);
  deps.librarySources.needReconnecting(connectionId, "credential_invalid");
  now = new Date("2026-02-01T00:00:00.000Z");
  const renamed = { ...acmeWiki, name: "Acme wiki (renamed)" };

  const result = await reconnectAs(deps, other.auth, connectionId, renamed);

  expect(result).toEqual({ ok: true, value: { connectionId, provider: "notion", reconnected: true } });
  expect(credentialsOf(deps)).toEqual([{ connectionId, account: renamed, status: "active" }]);
  expect(await listed(deps, owner.auth)).toEqual([
    { id: connectionId, by: "Grace", at: new Date("2026-02-01T00:00:00.000Z"), account: renamed },
  ]);
  expect(deps.librarySources.reconnections).toEqual([
    { workspaceId: owner.auth.workspaceId, connectionId, accountChanged: false },
  ]);
});

// fails if: Google Drive is held to the account it was connected with, "Connected by" stays the one before, or the
// Connectors are not told the account changed, so its sync takes what the old account read as read by the new one
it("reconnecting Google Drive with another account is accepted, Connected by and the account change, and the Connectors know", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);

  const result = await reconnectAs(deps, other.auth, connectionId, graceAtGoogle);

  expect(result).toEqual({ ok: true, value: { connectionId, provider: "google_drive", reconnected: true } });
  expect(credentialsOf(deps)).toEqual([{ connectionId, account: graceAtGoogle, status: "active" }]);
  expect((await listed(deps, owner.auth)).map(({ by, account }) => ({ by, account }))).toEqual([
    { by: "Grace", account: graceAtGoogle },
  ]);
  expect(deps.librarySources.reconnections).toEqual([
    { workspaceId: owner.auth.workspaceId, connectionId, accountChanged: true },
  ]);
});

// fails if: the answer of an older reconnection, arriving after a newer one, writes its account and "Connected by"
// over the newer's, so the Connection shows an account other than the one in the vault
it("of two reconnections, the Connection keeps the account and the person of the one the vault kept last", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const approved = async (auth: AuthContext, account: ConnectedAccount) => {
    const started = await startReconnection(deps, auth, { connectionId });
    if (!started.ok) throw new Error(started.error.code);
    return deps.connectionCredentials.approve(started.value.authorizationUrl, account);
  };
  const olderBack = await approved(owner.auth, adaAtGoogle);
  const newerBack = await approved(other.auth, graceAtGoogle);
  const held = deps.connectionCredentials.holdNextAnswer();

  const older = completeConnection(deps, owner.auth, olderBack);
  await held.arrived;
  const newer = await completeConnection(deps, other.auth, newerBack);
  held.release();

  expect([(await older).ok, newer.ok]).toEqual([true, true]);
  expect(credentialsOf(deps)).toEqual([{ connectionId, account: graceAtGoogle, status: "active" }]);
  expect((await listed(deps, owner.auth)).map(({ by, account }) => ({ by, account }))).toEqual([
    { by: "Grace", account: graceAtGoogle },
  ]);
});

// fails if: a member starts reconnecting, or a state is kept for them
it("a member cannot reconnect a Connection: refused with the error of permission, and no state is kept", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const connectionId = await connect(deps, owner.auth, "notion", acmeWiki);

  const started = await startReconnection(deps, member.auth, { connectionId });

  expect(started).toEqual({ ok: false, error: { code: "forbidden" } });
  const states = await deps.db.$client.query(
    "select 1 from oauth_state where workspace_id = $1 and connection_id is not null",
    [owner.auth.workspaceId],
  );
  expect(states.rowCount).toBe(0);
});

// fails if: an Owner starts reconnecting a Connection of another workspace, or learns it exists
it("an Owner of another workspace gets the Connection as not found, and no state is kept for it", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, grace, "Globex");
  const connectionId = await connect(deps, acme.auth, "notion", acmeWiki);

  const started = await startReconnection(deps, globex.auth, { connectionId });

  expect(started).toEqual({ ok: false, error: { code: "connection_not_found" } });
  const states = await deps.db.$client.query("select 1 from oauth_state where connection_id is not null");
  expect(states.rowCount).toBe(0);
});

// fails if: the Connection is updated on the role read before the exchange, or the tokens a demoted person granted
// stay usable
it("an Owner demoted while the provider exchanges the code is refused, and the tokens they granted are not used", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const started = await startReconnection(deps, other.auth, { connectionId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, graceAtGoogle);
  const held = deps.connectionCredentials.holdNextExchange();

  const completing = completeConnection(deps, other.auth, back);
  await held.arrived;
  const demoted = await changeWorkspaceRole(deps, owner.auth, { userId: other.auth.userId, role: "member" });
  held.release();
  const result = await completing;

  expect(demoted.ok).toBe(true);
  expect(result).toEqual({ ok: false, error: { code: "forbidden", reconnect: "google_drive" } });
  expect(credentialsOf(deps)).toEqual([{ connectionId, account: graceAtGoogle, status: "invalid" }]);
  expect((await listed(deps, owner.auth)).map(({ by, account }) => ({ by, account }))).toEqual([
    { by: "Ada", account: adaAtGoogle },
  ]);
  expect(deps.librarySources.reconnections).toEqual([]);
});

// fails if: the Connectors down is taken as a reconnection that resumed the cycles, or throws
it("a reconnection the Connectors do not take is told as unavailable, so the Owner tries again", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connect(deps, owner.auth, "notion", acmeWiki);
  deps.librarySources.failReconnections();

  const result = await reconnectAs(deps, owner.auth, connectionId, acmeWiki);

  expect(result).toEqual({ ok: false, error: { code: "provider_unavailable", reconnect: "notion" } });
});

// fails if: the start and the return of a reconnection are not logged with the Connection, the provider and the
// outcome, or a log line carries the state or the code
it("the start and the return of a reconnection are logged with the Connection and the outcome, never the state", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connect(deps, owner.auth, "notion", acmeWiki);
  const started = await startReconnection(deps, owner.auth, { connectionId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, otherWiki);
  await completeConnection(deps, owner.auth, back);

  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("connection reconnect"));
  expect(lines.map(({ msg, provider, outcome, connectionId }) => ({ msg, provider, outcome, connectionId }))).toEqual([
    {
      msg: "connection reconnect started",
      provider: "notion",
      outcome: "ok",
      connectionId: `connection_${connectionId}`,
    },
    {
      msg: "connection reconnect returned",
      provider: "notion",
      outcome: "reconnect_other_workspace",
      connectionId: `connection_${connectionId}`,
    },
  ]);
  const everything = JSON.stringify(deps.logger.lines);
  expect(everything).not.toContain(back.state);
  expect("code" in back && everything.includes(back.code)).toBe(false);
});

// fails if: the full load an account change calls for is a notice computed once, so a notice the Connectors did not
// take, retried with the same account, goes out without it, and a notice taken twice keeps the load from being asked again
it("a Drive account change whose notice is lost still asks the Connectors for a full load when retried, and again when repeated", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const notify = deps.librarySources.reconnected.bind(deps.librarySources);
  let lost = true;
  deps.librarySources.reconnected = async (...args) => {
    if (!lost) return notify(...args);
    // Taken by the Connectors, but the answer never reaches the API.
    await notify(...args);
    return { ok: false, error: { code: "source_unavailable" } };
  };

  const refused = await reconnectAs(deps, owner.auth, connectionId, graceAtGoogle);
  lost = false;
  const retried = await reconnectAs(deps, owner.auth, connectionId, graceAtGoogle);
  const after = await reconnectAs(deps, owner.auth, connectionId, graceAtGoogle);

  expect(refused).toEqual({ ok: false, error: { code: "provider_unavailable", reconnect: "google_drive" } });
  expect([retried.ok, after.ok]).toEqual([true, true]);
  expect(deps.librarySources.reconnections.map(({ accountChanged }) => accountChanged)).toEqual([true, true, false]);
});

// fails if: the account change is computed against the account read before the exchange, so a reconnection that went
// back to the first account, recorded after another reconnection changed it, skips the full load
it("of two concurrent Drive reconnections, A to the first account released last after B to another, both ask for a full load", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const started = await startReconnection(deps, owner.auth, { connectionId });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, adaAtGoogle);
  const held = deps.connectionCredentials.holdNextExchange();

  const a = completeConnection(deps, owner.auth, back);
  await held.arrived;
  const b = await reconnectAs(deps, other.auth, connectionId, graceAtGoogle).finally(() => held.release());

  expect([(await a).ok, b.ok]).toEqual([true, true]);
  expect(credentialsOf(deps)).toEqual([{ connectionId, account: adaAtGoogle, status: "active" }]);
  expect((await listed(deps, owner.auth)).map(({ by, account }) => ({ by, account }))).toEqual([
    { by: "Ada", account: adaAtGoogle },
  ]);
  expect(deps.librarySources.reconnections.map(({ accountChanged }) => accountChanged)).toEqual([true, true]);
});

// fails if: the Connectors' confirmation of an older reconnection clears the full load a newer one recorded while that
// word was on its way, so the newer, its own word lost, is retried without it
it("a full load recorded while an older reconnection's word is on its way stays pending until its own word is taken", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const notify = deps.librarySources.reconnected.bind(deps.librarySources);
  let calls = 0;
  let newer: Awaited<ReturnType<typeof reconnectAs>> | undefined;
  deps.librarySources.reconnected = async (...args) => {
    calls += 1;
    const call = calls;
    const taken = await notify(...args);
    // The older's word reaches the Connectors; before its answer, the newer reconnection is recorded and its word lost.
    if (call === 1) newer = await reconnectAs(deps, owner.auth, connectionId, adaAtGoogle);
    return call === 2 ? { ok: false, error: { code: "source_unavailable" } } : taken;
  };

  const older = await reconnectAs(deps, other.auth, connectionId, graceAtGoogle);
  const retried = await reconnectAs(deps, owner.auth, connectionId, adaAtGoogle);

  expect([older.ok, newer?.ok, retried.ok]).toEqual([true, false, true]);
  expect(deps.librarySources.reconnections.map(({ accountChanged }) => accountChanged)).toEqual([true, true, true]);
});

// fails if: the full load a lost word left pending waits for the Owner to reconnect again, so a Connection whose
// reconnection the Owner does not retry goes on without it; or it is asked again once the Connectors took it
it("a full load whose word never reached the Connectors is asked once the Owner reads the Connection, and only once", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connectionId = await connect(deps, owner.auth, "google_drive", adaAtGoogle);
  const notify = deps.librarySources.reconnected.bind(deps.librarySources);
  let down = true;
  deps.librarySources.reconnected = async (...args) =>
    down ? { ok: false, error: { code: "source_unavailable" } } : notify(...args);

  const refused = await reconnectAs(deps, owner.auth, connectionId, graceAtGoogle);
  down = false;
  const first = await getConnectionSync(deps, owner.auth, { connectionId });
  const second = await getConnectionSync(deps, owner.auth, { connectionId });

  expect(refused).toEqual({ ok: false, error: { code: "provider_unavailable", reconnect: "google_drive" } });
  expect([first.ok, second.ok]).toEqual([true, true]);
  expect(deps.librarySources.reconnections.map(({ accountChanged }) => accountChanged)).toEqual([true]);
});
