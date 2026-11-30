import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { classifyToolOperations } from "./classify-tool-operations.ts";
import { completeToolOAuth } from "./complete-tool-oauth.ts";
import { createTool } from "./create-tool.ts";
import { getTool } from "./get-tool.ts";
import { refreshToolOperations } from "./refresh-tool-operations.ts";
import { replaceToolToken } from "./replace-tool-token.ts";
import { retireTool } from "./retire-tool.ts";
import { startToolOAuth, startToolReconnection } from "./start-tool-oauth.ts";
import { listToolOperationChanges } from "./tool-operation-changes.ts";

// #1407 (ADR-0063, amended): the Run Worker reads every active Tool's list again each day and applies what changed,
// recorded in the Tool's changes.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@other.test", name: "Linus" };
const LINEAR = "https://mcp.linear.test/mcp";
const OTHER_LINEAR = "https://mcp.other-linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";

const schema = (properties: Record<string, unknown>) => ({ type: "object", properties });
const listIssues: ToolServerOperation = {
  name: "list_issues",
  description: "List issues",
  inputSchema: schema({ team: { type: "string" } }),
  readOnlyHint: true,
};
const getIssue: ToolServerOperation = {
  name: "get_issue",
  description: "Get an issue",
  inputSchema: schema({ id: { type: "string" } }),
  readOnlyHint: true,
};
const createIssue: ToolServerOperation = {
  name: "create_issue",
  description: "Create an issue",
  inputSchema: schema({ title: { type: "string" } }),
  readOnlyHint: false,
};

/** A clock the test moves, so each refresh is told apart from the creation. */
function movableClock(iso: string): Clock & { advance(ms: number): void } {
  let now = new Date(iso);
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const DAY = 24 * 60 * 60_000;

function withLinear() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, [listIssues, getIssue, createIssue]);
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const deps = makeTestDeps({ toolServer, clock });
  const refresh = () => refreshToolOperations({ ...deps, toolTokens: deps.toolTokens });
  return { deps, toolServer, clock, refresh };
}

async function linearOf(
  deps: ReturnType<typeof makeTestDeps>,
  owner: AuthContext,
  input: { serverUrl?: string; read?: string[] } = {},
) {
  const created = await createTool(deps, owner, {
    name: "Linear",
    serverUrl: input.serverUrl ?? LINEAR,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const operations = (input.read ?? []).map((name) => ({ name, access: "read" as const }));
  if (operations.length > 0) {
    const classified = await classifyToolOperations(deps, owner, { toolId: created.value.id, operations });
    if (!classified.ok) throw new Error(classified.error.code);
  }
  return created.value.id;
}

async function operationsOf(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, toolId: string) {
  const read = await getTool(deps, owner, { toolId });
  if (!read.ok) throw new Error(read.error.code);
  return read.value.operations.map(({ name, description, access }) => ({ name, description, access }));
}

async function changesOf(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, toolId: string) {
  const changes = await listToolOperationChanges(deps, owner, toolId);
  if (!changes.ok) throw new Error(changes.error.code);
  return changes.value;
}

// fails if: a new, changed or removed operation is not applied, a changed "Read" one keeps running without approval,
// or the change is not recorded with how it was before and after
it("a new, a changed and a removed operation are applied and recorded, and a changed Read one needs approval", async () => {
  const { deps, toolServer, clock, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth, { read: ["list_issues"] });
  const deleteIssue = {
    name: "delete_issue",
    description: "Delete an issue",
    inputSchema: schema({}),
    readOnlyHint: false,
  };
  toolServer.serve(LINEAR, TOKEN, [{ ...listIssues, description: "List and archive issues" }, getIssue, deleteIssue]);
  clock.advance(DAY);

  const counts = await refresh();

  expect(counts).toEqual({ tools: 1, added: 1, changed: 1, removed: 1, failed: 0 });
  expect(await operationsOf(deps, owner.auth, toolId)).toEqual([
    // ADR-0168: a new operation is classified by its verb and the server's hint: delete is sensitive.
    { name: "delete_issue", description: "Delete an issue", access: "sensitive" },
    { name: "get_issue", description: "Get an issue", access: "read" },
    { name: "list_issues", description: "List and archive issues", access: "write" },
  ]);
  const at = new Date("2026-03-02T08:00:00.000Z");
  const changes = await changesOf(deps, owner.auth, toolId);
  expect(changes.map(({ operationName, change }) => [operationName, change]).sort()).toEqual([
    ["create_issue", "removed"],
    ["delete_issue", "added"],
    ["list_issues", "changed"],
  ]);
  expect(changes.find((each) => each.change === "changed")).toEqual({
    operationName: "list_issues",
    change: "changed",
    before: { description: "List issues", inputSchema: schema({ team: { type: "string" } }), access: "read" },
    after: {
      description: "List and archive issues",
      inputSchema: schema({ team: { type: "string" } }),
      access: "write",
    },
    createdAt: at,
  });
  expect(changes.find((each) => each.change === "removed")).toMatchObject({
    before: { description: "Create an issue", access: "write" },
    after: null,
  });
  expect(changes.find((each) => each.change === "added")).toMatchObject({
    before: null,
    after: { description: "Delete an issue", access: "sensitive" },
  });
});

// fails if: a refresh that finds the same list records something, or changes the Owner's classification
it("two refreshes in a row with no change on the server record nothing", async () => {
  const { deps, clock, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth, { read: ["list_issues"] });

  clock.advance(DAY);
  const first = await refresh();
  clock.advance(DAY);
  const second = await refresh();

  expect(first).toEqual({ tools: 1, added: 0, changed: 0, removed: 0, failed: 0 });
  expect(second).toEqual({ tools: 1, added: 0, changed: 0, removed: 0, failed: 0 });
  expect(await changesOf(deps, owner.auth, toolId)).toEqual([]);
  expect((await operationsOf(deps, owner.auth, toolId)).find((each) => each.name === "list_issues")?.access).toBe(
    "read",
  );
});

// fails if: a server that is down empties the Tool's list or records a removal
it("a server that does not answer changes nothing", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const before = await operationsOf(deps, owner.auth, toolId);
  toolServer.failNext("server_unavailable");

  const counts = await refresh();

  expect(counts).toEqual({ tools: 1, added: 0, changed: 0, removed: 0, failed: 1 });
  expect(await operationsOf(deps, owner.auth, toolId)).toEqual(before);
  expect(await changesOf(deps, owner.auth, toolId)).toEqual([]);
});

// fails if: a refused token removes the operations, or does not mark the Tool to be reconnected, or a Tool waiting to be
// reconnected is still read with the refused token
it("a token refused keeps the operations and marks the Tool Needs reconnecting, which is not read again", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const before = await operationsOf(deps, owner.auth, toolId);
  toolServer.serve(LINEAR, "lin_api_another-token", [listIssues]);

  const counts = await refresh();
  const again = await refresh();

  expect(counts).toEqual({ tools: 1, added: 0, changed: 0, removed: 0, failed: 1 });
  expect(again).toEqual({ tools: 0, added: 0, changed: 0, removed: 0, failed: 0 });
  const read = await getTool(deps, owner.auth, { toolId });
  expect(read.ok && read.value.needsReconnecting).toBe(true);
  expect(await operationsOf(deps, owner.auth, toolId)).toEqual(before);
});

// fails if: a retired Tool is still read
it("a retired Tool is not read", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const retired = await retireTool(deps, owner.auth, { toolId });
  expect(retired.ok).toBe(true);
  const listed = toolServer.requests.length;

  expect(await refresh()).toEqual({ tools: 0, added: 0, changed: 0, removed: 0, failed: 0 });
  expect(toolServer.requests.length).toBe(listed);
});

// fails if: one workspace's server change reaches another workspace's Tool, or its changes can be read from outside
it("each workspace's Tool follows its own server, and its changes are only its Owner's to read", async () => {
  const { deps, toolServer, refresh } = withLinear();
  toolServer.serve(OTHER_LINEAR, TOKEN, [listIssues, getIssue, createIssue]);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, linus);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const toolId = await linearOf(deps, owner.auth);
  const otherToolId = await linearOf(deps, outsider.auth, { serverUrl: OTHER_LINEAR });
  toolServer.serve(LINEAR, TOKEN, [listIssues]);

  const counts = await refresh();

  expect(counts).toEqual({ tools: 2, added: 0, changed: 0, removed: 2, failed: 0 });
  expect((await operationsOf(deps, owner.auth, toolId)).map((each) => each.name)).toEqual(["list_issues"]);
  expect((await operationsOf(deps, outsider.auth, otherToolId)).map((each) => each.name)).toEqual([
    "create_issue",
    "get_issue",
    "list_issues",
  ]);
  expect(await changesOf(deps, outsider.auth, otherToolId)).toEqual([]);
  expect(await changesOf(deps, owner.auth, toolId)).toHaveLength(2);
  const notFound = { ok: false, error: { code: "tool_not_found" } };
  expect(await listToolOperationChanges(deps, outsider.auth, toolId)).toEqual(notFound);
  expect(await listToolOperationChanges(deps, member.auth, toolId)).toEqual(notFound);
});

// fails if: a list read with the token before the Owner gave a new one is applied over the list read with the new one
it("a list read while the Owner gives a new token is dropped, and the Tool keeps the list of the new token", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const held = toolServer.holdNextList();
  const refreshing = refresh();
  await held.arrived;
  toolServer.serve(LINEAR, "lin_api_new-token", [listIssues, getIssue]);
  const replaced = await replaceToolToken(deps, owner.auth, { toolId, token: "lin_api_new-token" });
  expect(replaced.ok).toBe(true);
  // What the old token would read once released: a list the Owner never saw.
  toolServer.serve(LINEAR, TOKEN, [listIssues]);
  toolServer.alsoTakes(LINEAR, "lin_api_new-token");
  held.release();

  expect(await refreshing).toEqual({ tools: 0, added: 0, changed: 0, removed: 0, failed: 0 });
  expect((await operationsOf(deps, owner.auth, toolId)).map((each) => each.name)).toEqual(["get_issue", "list_issues"]);
  // Only the Owner's update is recorded (create_issue left); the dropped reading's removal of get_issue is not.
  expect(
    (await changesOf(deps, owner.auth, toolId)).map(({ operationName, change }) => [operationName, change]),
  ).toEqual([["create_issue", "removed"]]);
});

// fails if: a Tool retired while its list was read gets the list applied or a change recorded
it("a Tool retired while its list is read gets nothing applied", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const held = toolServer.holdNextList();
  const refreshing = refresh();
  await held.arrived;
  toolServer.serve(LINEAR, TOKEN, [listIssues]);
  const retired = await retireTool(deps, owner.auth, { toolId });
  expect(retired.ok).toBe(true);
  held.release();

  expect(await refreshing).toEqual({ tools: 0, added: 0, changed: 0, removed: 0, failed: 0 });
  expect(await changesOf(deps, owner.auth, toolId).catch((error: Error) => error.message)).toBe("tool_not_found");
});

/** #642: a Tool of `owner`'s workspace connected to the fake server at LINEAR by its OAuth, which grants `token`. */
async function oauthLinearOf(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, token: string) {
  const started = await startToolOAuth(deps, owner, { name: "Linear", serverUrl: LINEAR, audienceCollectionId: null });
  if (!started.ok) throw new Error(started.error.code);
  const completed = await completeToolOAuth(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, token),
  );
  if (!completed.ok) throw new Error(completed.error.code);
  return completed.value.toolId;
}

// fails if: a list read with the credential an OAuth reconnection replaced is applied over the reconnected Tool's list
it("a list read while the Owner reconnects the Tool by OAuth is dropped, and the Tool keeps the reconnection's list", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await oauthLinearOf(deps, owner.auth, TOKEN);
  const held = toolServer.holdNextList();
  const refreshing = refresh();
  await held.arrived;
  toolServer.serve(LINEAR, "oauth-access-token-2", [listIssues, getIssue]);
  const reconnecting = await startToolReconnection(deps, owner.auth, { toolId });
  if (!reconnecting.ok) throw new Error(reconnecting.error.code);
  const back = deps.connectionCredentials.approveMcp(reconnecting.value.authorizationUrl, "oauth-access-token-2");
  const reconnected = await completeToolOAuth(deps, owner.auth, back);
  expect(reconnected.ok).toBe(true);
  // What the replaced credential's token would read once released: a list the Owner never saw.
  toolServer.serve(LINEAR, TOKEN, [listIssues]);
  held.release();

  expect(await refreshing).toEqual({ tools: 0, added: 0, changed: 0, removed: 0, failed: 0 });
  expect((await operationsOf(deps, owner.auth, toolId)).map((each) => each.name)).toEqual(["get_issue", "list_issues"]);
});

// fails if: "Update list" installs a changed operation without sending a "Read" one back to approval or recording it,
// which the next daily refresh, finding the same fingerprint, would never catch
it("Update list with a changed operation sends a Read one back to Needs approval and records the change", async () => {
  const { deps, toolServer } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth, { read: ["list_issues"] });
  toolServer.serve(LINEAR, TOKEN, [{ ...listIssues, description: "List and archive issues" }, getIssue, createIssue]);

  const updated = await replaceToolToken(deps, owner.auth, { toolId, token: TOKEN });

  expect(updated.ok).toBe(true);
  expect((await operationsOf(deps, owner.auth, toolId)).find((each) => each.name === "list_issues")).toEqual({
    name: "list_issues",
    description: "List and archive issues",
    access: "write",
  });
  expect(
    (await changesOf(deps, owner.auth, toolId)).map(({ operationName, change }) => [operationName, change]),
  ).toEqual([["list_issues", "changed"]]);
});

// fails if: a list that names an operation twice, with two contracts, is applied, recording two changes of one row
it("a list that names an operation twice changes nothing", async () => {
  const { deps, toolServer, refresh } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  const before = await operationsOf(deps, owner.auth, toolId);
  toolServer.serve(LINEAR, TOKEN, [
    { ...listIssues, description: "List issues, first" },
    getIssue,
    createIssue,
    { ...listIssues, description: "List issues, second" },
  ]);

  expect(await refresh()).toEqual({ tools: 1, added: 0, changed: 0, removed: 0, failed: 1 });
  expect(await operationsOf(deps, owner.auth, toolId)).toEqual(before);
  expect(await changesOf(deps, owner.auth, toolId)).toEqual([]);
});
