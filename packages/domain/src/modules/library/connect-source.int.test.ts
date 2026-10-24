import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { completeConnection } from "./complete-connection.ts";
import { listConnections } from "./list-connections.ts";
import { startConnection } from "./start-connection.ts";

// #247: an Owner connects Notion or Google Drive by OAuth; the state ties the return to who started it.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const notionAccount = { id: "notion-ws-1", name: "Acme wiki", email: "admin@acme.test" };

async function connectionRows(workspaceId: string) {
  const rows = await testWorker().db.$client.query(
    "select kind from connection where workspace_id = $1 and kind <> 'files'",
    [workspaceId],
  );
  return rows.rows;
}

// fails if: a return carrying another person's state creates a Connection or a credential for the one who sent it
it("a return with the state of another person is refused and creates nothing", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);

  const result = await completeConnection(deps, other.auth, back);

  expect(result).toEqual({ ok: false, error: { code: "oauth_state_invalid" } });
  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await connectionRows(owner.auth.workspaceId)).toEqual([]);
  expect(await listConnections(deps, owner.auth)).toEqual({ ok: true, value: [] });
});

// fails if: a source connected by OAuth is not recorded with who connected it, when, the account and its kind
it("an Owner connects Notion and Google Drive, each recorded with who connected it, when and the account", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  for (const [provider, account] of [
    ["notion", notionAccount],
    ["google_drive", { id: "google-ada", name: "Ada", email: "agora-admin@acme.test" }],
  ] as const) {
    const started = await startConnection(deps, owner.auth, { provider });
    if (!started.ok) throw new Error(started.error.code);
    const back = deps.connectionCredentials.approve(started.value.authorizationUrl, account);
    const result = await completeConnection(deps, owner.auth, back);
    expect(result.ok).toBe(true);
  }

  const listed = await listConnections(deps, owner.auth);
  if (!listed.ok) throw new Error(listed.error.code);
  // The fixed clock gives both the same instant: the order between them is the ids', so the test sorts by kind.
  const byKind = [...listed.value].sort((a, b) => b.kind.localeCompare(a.kind));
  expect(byKind.map(({ id: _id, connectedBy, ...rest }) => ({ ...rest, by: connectedBy.name }))).toEqual([
    {
      kind: "notion",
      name: "Notion",
      by: "Ada",
      connectedAt: new Date("2026-01-01T00:00:00.000Z"),
      account: { id: "notion-ws-1", name: "Acme wiki", email: "admin@acme.test" },
    },
    {
      kind: "google_drive",
      name: "Google Drive",
      by: "Ada",
      connectedAt: new Date("2026-01-01T00:00:00.000Z"),
      account: { id: "google-ada", name: "Ada", email: "agora-admin@acme.test" },
    },
  ]);
  expect(deps.connectionCredentials.credentials.map((each) => each.connectionId).sort()).toEqual(
    listed.value.map((each) => each.id).sort(),
  );
});

// fails if: a state is taken a second time, or after its 10 minutes, or one never started is accepted
it("a state that is unknown, used already or past its 10 minutes is refused and creates nothing more", async () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  let now = start;
  const deps = makeTestDeps({ clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const startNotion = async () => {
    const started = await startConnection(deps, owner.auth, { provider: "notion" });
    if (!started.ok) throw new Error(started.error.code);
    return deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);
  };

  const first = await startNotion();
  expect((await completeConnection(deps, owner.auth, first)).ok).toBe(true);
  const reused = await completeConnection(deps, owner.auth, { ...first, code: "another-code" });
  const unknown = await completeConnection(deps, owner.auth, { state: "never-started", code: "a-code" });
  const late = await startNotion();
  now = new Date(start.getTime() + 10 * 60_000);
  const expired = await completeConnection(deps, owner.auth, late);

  expect([reused, unknown, expired]).toEqual([
    { ok: false, error: { code: "oauth_state_invalid" } },
    { ok: false, error: { code: "oauth_state_invalid" } },
    { ok: false, error: { code: "oauth_state_invalid" } },
  ]);
  expect(deps.connectionCredentials.credentials).toHaveLength(1);
  expect(await connectionRows(owner.auth.workspaceId)).toEqual([{ kind: "notion" }]);
});

// fails if: a state just inside its deadline is refused
it("a state used 1 ms before its 10 minutes end is accepted", async () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  let now = start;
  const deps = makeTestDeps({ clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);

  now = new Date(start.getTime() + 10 * 60_000 - 1);
  expect((await completeConnection(deps, owner.auth, back)).ok).toBe(true);
});

// fails if: a member starts the flow, or a state is kept for them
it("a member cannot start connecting a source", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const started = await startConnection(deps, member.auth, { provider: "google_drive" });

  expect(started).toEqual({ ok: false, error: { code: "forbidden" } });
  const states = await testWorker().db.$client.query("select 1 from oauth_state where workspace_id = $1", [
    owner.auth.workspaceId,
  ]);
  expect(states.rowCount).toBe(0);
  expect(await listConnections(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a refusal at the provider, or a code the provider does not take, still creates a Connection
it("a refusal at the provider, a code the provider refuses and a provider down create nothing", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const authorize = async () => {
    const started = await startConnection(deps, owner.auth, { provider: "notion" });
    if (!started.ok) throw new Error(started.error.code);
    return started.value.authorizationUrl;
  };

  const denied = await completeConnection(deps, owner.auth, deps.connectionCredentials.deny(await authorize()));
  const forged = await completeConnection(deps, owner.auth, {
    state: new URL(await authorize()).searchParams.get("state") ?? "",
    code: "forged",
  });
  const approved = deps.connectionCredentials.approve(await authorize(), notionAccount);
  deps.connectionCredentials.failNextExchange();
  const down = await completeConnection(deps, owner.auth, approved);

  expect([denied, forged, down]).toEqual([
    { ok: false, error: { code: "oauth_denied" } },
    { ok: false, error: { code: "oauth_code_refused" } },
    { ok: false, error: { code: "provider_unavailable" } },
  ]);
  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await connectionRows(owner.auth.workspaceId)).toEqual([]);
});

// fails if: the Connection is created on the role read before the exchange, by an Owner demoted while it ran
it("an Owner demoted while the provider exchanges the code is refused and keeps no Connection nor credential", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);
  const held = deps.connectionCredentials.holdNextExchange();

  const completing = completeConnection(deps, owner.auth, back);
  await held.arrived;
  const demoted = await changeWorkspaceRole(deps, other.auth, { userId: owner.auth.userId, role: "member" });
  held.release();
  const result = await completing;

  expect(demoted.ok).toBe(true);
  expect(result).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await connectionRows(owner.auth.workspaceId)).toEqual([]);
  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: a state started in one workspace is taken in another, or one workspace lists the other's Connections
it("a state started in one workspace is not taken in another, and each lists only its own Connections", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada, "Acme");
  const globex = await ownerOfNewWorkspace(deps, grace, "Globex");
  // A person is in one workspace only, so this context cannot come from a session: it stands for a bug that loses the
  // workspace on the way, and proves the state is looked for in the caller's workspace alone.
  const adaInGlobex = { auth: { ...acme.auth, workspaceId: globex.auth.workspaceId } };
  const started = await startConnection(deps, acme.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);

  const elsewhere = await completeConnection(deps, adaInGlobex.auth, back);
  const here = await completeConnection(deps, acme.auth, back);

  expect(elsewhere).toEqual({ ok: false, error: { code: "oauth_state_invalid" } });
  expect(here.ok).toBe(true);
  expect(await listConnections(deps, globex.auth)).toEqual({ ok: true, value: [] });
  const listed = await listConnections(deps, acme.auth);
  expect(listed.ok && listed.value.map((each) => each.kind)).toEqual(["notion"]);
});

// fails if: the state or the code reaches a log line, or the start and the return are not logged by outcome
it("the start and the return are logged by provider and outcome, never with the state or the code", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, notionAccount);
  const done = await completeConnection(deps, owner.auth, back);
  if (!done.ok) throw new Error(done.error.code);

  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("connection "));
  expect(lines.map(({ msg, provider, outcome }) => ({ msg, provider, outcome }))).toEqual([
    { msg: "connection started", provider: "notion", outcome: "ok" },
    { msg: "connection returned", provider: "notion", outcome: "connected" },
  ]);
  expect(lines[1]?.connectionId).toBe(`connection_${done.value.connectionId}`);
  const everything = JSON.stringify(deps.logger.lines);
  expect(everything).not.toContain(back.state);
  expect("code" in back && everything.includes(back.code)).toBe(false);
});

// fails if: a refused return with a valid state is logged without the provider it was started for
it("a refused return is logged with the provider of its state", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);

  await completeConnection(deps, owner.auth, deps.connectionCredentials.deny(started.value.authorizationUrl));
  await completeConnection(deps, owner.auth, { state: "never-started", code: "a-code" });

  const returned = deps.logger.lines.filter((line) => line.msg === "connection returned");
  expect(returned.map(({ provider, outcome }) => ({ provider, outcome }))).toEqual([
    { provider: "notion", outcome: "oauth_denied" },
    { provider: undefined, outcome: "oauth_state_invalid" },
  ]);
});

// fails if: the database takes a Connection of Notion without every field of the OAuth flow, which the lists cannot read
it("the database refuses a Connection of Notion with only some of the fields of the OAuth flow", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const insert = (columns: string, values: string) =>
    testWorker()
      .db.$client.query(
        `insert into connection (id, workspace_id, kind, name, created_at, status${columns})
         values (gen_random_uuid(), $1, 'notion', 'Notion', now(), 'active'${values})`,
        [owner.auth.workspaceId],
      )
      .then(
        () => "inserted",
        (error: { code?: string }) => error.code,
      );

  const refused = [
    await insert(", account_id", ", 'notion-ws-1'"),
    await insert(", account_id, credential_id", ", 'notion-ws-1', gen_random_uuid()"),
    await insert("", ""),
  ];

  expect(refused).toEqual(["23514", "23514", "23514"]);
  expect(await listConnections(deps, owner.auth)).toEqual({ ok: true, value: [] });
});

// fails if: the state itself is stored, so whoever reads the table can finish another person's flow
it("only the SHA-256 of the state is kept in the database", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startConnection(deps, owner.auth, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const state = new URL(started.value.authorizationUrl).searchParams.get("state") ?? "";

  const rows = await testWorker().db.$client.query("select * from oauth_state where workspace_id = $1", [
    owner.auth.workspaceId,
  ]);

  expect(rows.rows.map((row) => row.state_hash)).toEqual([createHash("sha256").update(state).digest("hex")]);
  expect(JSON.stringify(rows.rows)).not.toContain(state);
});
