import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { listToolEntries } from "../rooms/index.ts";
import { changeToolAudience } from "./change-tool-audience.ts";
import { classifyToolOperations } from "./classify-tool-operations.ts";
import { createCollection } from "./create-collection.ts";
import { createTool } from "./create-tool.ts";
import { getTool } from "./get-tool.ts";
import { listTools } from "./list-tools.ts";
import { removeConnection } from "./remove-connection.ts";
import { replaceToolToken } from "./replace-tool-token.ts";
import { retireTool } from "./retire-tool.ts";
import { markToolNeedsReconnecting } from "./room-tools.ts";
import { findToolRecord } from "./tools.repo.ts";

// #382: an Owner binds a Tool to a remote MCP server with a shared account; its operations come from the server.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const LINEAR = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";

const schema = (properties: Record<string, unknown>) => ({ type: "object", properties });
const linearOperations: ToolServerOperation[] = [
  {
    name: "list_issues",
    description: "List issues",
    inputSchema: schema({ team: { type: "string" } }),
    readOnlyHint: true,
  },
  {
    name: "get_issue",
    description: "Get an issue",
    inputSchema: schema({ id: { type: "string" } }),
    readOnlyHint: true,
  },
  {
    name: "create_issue",
    description: "Create an issue",
    inputSchema: schema({ title: { type: "string" } }),
    readOnlyHint: false,
  },
];

function withLinear() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, linearOperations);
  return { deps: makeTestDeps({ toolServer }), toolServer };
}

const linearTool = { name: "Linear", serverUrl: LINEAR, token: TOKEN, accountName: "agora-bot@acme.test" };

// fails if: an operation is not classified by the server's hint and the verb of its name when listed (ADR-0168), or
// the server's hint is lost
it("an Owner creates a Tool and each operation is classified by the server's hint and its verb, the hint kept apart", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const created = await createTool(deps, owner.auth, { ...linearTool, audienceCollectionId: null });
  if (!created.ok) throw new Error(created.error.code);
  const read = await getTool(deps, owner.auth, { toolId: created.value.id });
  if (!read.ok) throw new Error(read.error.code);

  expect(read.value.operations.map(({ name, access, readOnlyHint }) => ({ name, access, readOnlyHint }))).toEqual([
    { name: "create_issue", access: "write", readOnlyHint: false },
    { name: "get_issue", access: "read", readOnlyHint: true },
    { name: "list_issues", access: "read", readOnlyHint: true },
  ]);
  expect(read.value).toMatchObject({
    name: "Linear",
    serverUrl: LINEAR,
    audience: null,
    accountName: "agora-bot@acme.test",
    connectedBy: { id: owner.auth.userId, name: "Ada" },
    connectedAt: new Date("2026-01-01T00:00:00.000Z"),
  });
});

async function createdLinear(
  deps: ReturnType<typeof makeTestDeps>,
  owner: AuthContext,
  audience: string | null = null,
) {
  const created = await createTool(deps, owner, { ...linearTool, audienceCollectionId: audience });
  if (!created.ok) throw new Error(created.error.code);
  return created.value;
}

async function accessOf(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, toolId: string) {
  const read = await getTool(deps, owner, { toolId });
  if (!read.ok) throw new Error(read.error.code);
  return Object.fromEntries(read.value.operations.map((each) => [each.name, each.access]));
}

// fails if: the Owner's class is not kept, is lost when the list is read again, or a new operation with a sensitive
// verb arrives "Read" because the server says it only reads (ADR-0168)
it("an Owner's class of list_issues persists, and a new operation with a sensitive verb arrives sensitive", async () => {
  const { deps, toolServer } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);

  const marked = await classifyToolOperations(deps, owner.auth, {
    toolId: tool.id,
    operations: [{ name: "list_issues", access: "write" }],
  });
  expect(marked.ok).toBe(true);
  toolServer.serve(LINEAR, "lin_api_new-token", [
    ...linearOperations,
    { name: "delete_issue", description: null, inputSchema: schema({}), readOnlyHint: true },
  ]);
  const updated = await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_new-token" });

  expect(updated.ok).toBe(true);
  expect(await accessOf(deps, owner.auth, tool.id)).toEqual({
    create_issue: "write",
    delete_issue: "sensitive",
    get_issue: "read",
    list_issues: "write",
  });
  const credential = deps.connectionCredentials.credentials.find((each) => each.workspaceId === owner.auth.workspaceId);
  expect(credential && deps.connectionCredentials.tokenOf(credential.id)).toBe("lin_api_new-token");
});

// fails if: an operation the server no longer offers is still listed after the list is read again
it("an operation the server stops offering leaves the Tool when the list is updated", async () => {
  const { deps, toolServer } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  toolServer.serve(LINEAR, TOKEN, linearOperations.slice(0, 2));

  const updated = await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: TOKEN });

  expect(updated.ok).toBe(true);
  expect(Object.keys(await accessOf(deps, owner.auth, tool.id))).toEqual(["get_issue", "list_issues"]);
});

// fails if: a token the server refuses is kept, or a Tool is created with it
it("a token the server refuses gives tool_token_refused and keeps nothing", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const created = await createTool(deps, owner.auth, {
    ...linearTool,
    token: "lin_api_wrong",
    audienceCollectionId: null,
  });

  expect(created).toEqual({ ok: false, error: { code: "tool_token_refused" } });
  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await listTools(deps, owner.auth)).toEqual({ ok: true, value: [] });
});

// fails if: a new token the server refuses replaces the one kept, or changes the operations
it("a new token the server refuses gives tool_token_refused and keeps the old one", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);

  const updated = await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_wrong" });

  expect(updated).toEqual({ ok: false, error: { code: "tool_token_refused" } });
  const [credential] = deps.connectionCredentials.credentials;
  expect(credential && deps.connectionCredentials.tokenOf(credential.id)).toBe(TOKEN);
});

// fails if: the list and the page do not tell an Owner that a run's server refused the token, or keep telling it after
// a new token (#390)
it("a Tool whose token the server refused reads Needs reconnecting until an Owner gives a new one", async () => {
  const { deps, toolServer } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const record = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!record) throw new Error("no Tool");

  const before = await listTools(deps, owner.auth);
  await markToolNeedsReconnecting(deps, owner.auth, record, record.credentialGrant);
  const marked = await listTools(deps, owner.auth);
  const page = await getTool(deps, owner.auth, { toolId: tool.id });
  toolServer.serve(LINEAR, "lin_api_new-token", linearOperations);
  const replaced = await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_new-token" });
  const after = await getTool(deps, owner.auth, { toolId: tool.id });

  expect(before.ok && before.value.map((each) => each.needsReconnecting)).toEqual([false]);
  expect(marked.ok && marked.value.map((each) => each.needsReconnecting)).toEqual([true]);
  expect(page.ok && page.value.needsReconnecting).toBe(true);
  expect(replaced.ok && replaced.value.needsReconnecting).toBe(false);
  expect(after.ok && after.value.needsReconnecting).toBe(false);
});

// fails if: the day of the refusal is not kept, a second refusal of the same token moves it, or it outlives a new token
// (#405)
it("a Tool keeps the moment of the first refusal of its token until an Owner gives a new one", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, linearOperations);
  let now = new Date("2026-10-24T09:00:00.000Z");
  const deps = makeTestDeps({ toolServer, clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const record = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!record) throw new Error("no Tool");

  const before = await getTool(deps, owner.auth, { toolId: tool.id });
  now = new Date("2026-10-24T10:30:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, record, record.credentialGrant);
  now = new Date("2026-10-25T08:00:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, record, record.credentialGrant);
  const listed = await listTools(deps, owner.auth);
  const page = await getTool(deps, owner.auth, { toolId: tool.id });
  toolServer.serve(LINEAR, "lin_api_new-token", linearOperations);
  await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_new-token" });
  const after = await getTool(deps, owner.auth, { toolId: tool.id });

  expect(before.ok && before.value.needsReconnectingSince).toBe(null);
  expect(listed.ok && listed.value.map((each) => each.needsReconnectingSince)).toEqual([
    new Date("2026-10-24T10:30:00.000Z"),
  ]);
  expect(page.ok && page.value.needsReconnectingSince).toEqual(new Date("2026-10-24T10:30:00.000Z"));
  expect(after.ok && after.value.needsReconnectingSince).toBe(null);
});

// fails if: the refusal of a new token keeps the day the old one was refused (#405)
it("a Tool shows the day its new token was refused, not the day of the token it replaced", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, linearOperations);
  let now = new Date("2026-10-24T10:30:00.000Z");
  const deps = makeTestDeps({ toolServer, clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const old = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!old) throw new Error("no Tool");

  await markToolNeedsReconnecting(deps, owner.auth, old, old.credentialGrant);
  now = new Date("2026-10-25T09:00:00.000Z");
  toolServer.serve(LINEAR, "lin_api_new-token", linearOperations);
  await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_new-token" });
  const renewed = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!renewed) throw new Error("no Tool");
  now = new Date("2026-10-26T14:00:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, renewed, renewed.credentialGrant);
  const listed = await listTools(deps, owner.auth);
  const page = await getTool(deps, owner.auth, { toolId: tool.id });

  expect(listed.ok && listed.value.map((each) => each.needsReconnectingSince)).toEqual([
    new Date("2026-10-26T14:00:00.000Z"),
  ]);
  expect(page.ok && page.value.needsReconnecting).toBe(true);
  expect(page.ok && page.value.needsReconnectingSince).toEqual(new Date("2026-10-26T14:00:00.000Z"));
});

// fails if: a late refusal of the replaced token marks the new one or moves the day its own refusal shows (#405)
it("a late refusal of the replaced token changes nothing on the Tool's new token", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, linearOperations);
  let now = new Date("2026-10-24T10:30:00.000Z");
  const deps = makeTestDeps({ toolServer, clock: { now: () => now } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const old = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!old) throw new Error("no Tool");

  await markToolNeedsReconnecting(deps, owner.auth, old, old.credentialGrant);
  now = new Date("2026-10-25T09:00:00.000Z");
  toolServer.serve(LINEAR, "lin_api_new-token", linearOperations);
  await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_new-token" });
  const renewed = await findToolRecord(deps.db, owner.auth, tool.id);
  if (!renewed) throw new Error("no Tool");
  now = new Date("2026-10-25T11:00:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, old, old.credentialGrant);
  const afterLateRefusal = await getTool(deps, owner.auth, { toolId: tool.id });
  now = new Date("2026-10-26T14:00:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, renewed, renewed.credentialGrant);
  now = new Date("2026-10-27T08:00:00.000Z");
  await markToolNeedsReconnecting(deps, owner.auth, old, old.credentialGrant);
  const page = await getTool(deps, owner.auth, { toolId: tool.id });

  expect(afterLateRefusal.ok && afterLateRefusal.value.needsReconnecting).toBe(false);
  expect(afterLateRefusal.ok && afterLateRefusal.value.needsReconnectingSince).toBe(null);
  expect(page.ok && page.value.needsReconnecting).toBe(true);
  expect(page.ok && page.value.needsReconnectingSince).toEqual(new Date("2026-10-26T14:00:00.000Z"));
});

// fails if: a member of the workspace reads, creates, changes or retires a Tool
it("a member is refused every use case of the Tools, and the Tool stays as it was", async () => {
  const { deps, toolServer } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const tool = await createdLinear(deps, owner.auth);
  const requestsBefore = toolServer.requests.length;

  expect(await createTool(deps, member.auth, { ...linearTool, audienceCollectionId: null })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await listTools(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  const notFound = { ok: false, error: { code: "tool_not_found" } };
  expect(await getTool(deps, member.auth, { toolId: tool.id })).toEqual(notFound);
  expect(
    await classifyToolOperations(deps, member.auth, {
      toolId: tool.id,
      operations: [{ name: "list_issues", access: "off" }],
    }),
  ).toEqual(notFound);
  expect(await changeToolAudience(deps, member.auth, { toolId: tool.id, audienceCollectionId: null })).toEqual(
    notFound,
  );
  expect(await replaceToolToken(deps, member.auth, { toolId: tool.id, token: TOKEN })).toEqual(notFound);
  expect(await retireTool(deps, member.auth, { toolId: tool.id })).toEqual(notFound);

  expect(toolServer.requests.length).toBe(requestsBefore);
  expect(await accessOf(deps, owner.auth, tool.id)).toEqual({
    create_issue: "write",
    get_issue: "read",
    list_issues: "read",
  });
});

// fails if: an Owner of another workspace reads or changes a Tool that is not theirs
it("an Owner of another workspace neither sees nor changes the Tool", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, grace, "Globex");
  const tool = await createdLinear(deps, owner.auth);
  const notFound = { ok: false, error: { code: "tool_not_found" } };

  expect(await listTools(deps, outsider.auth)).toEqual({ ok: true, value: [] });
  expect(await getTool(deps, outsider.auth, { toolId: tool.id })).toEqual(notFound);
  expect(
    await classifyToolOperations(deps, outsider.auth, {
      toolId: tool.id,
      operations: [{ name: "list_issues", access: "off" }],
    }),
  ).toEqual(notFound);
  expect(await replaceToolToken(deps, outsider.auth, { toolId: tool.id, token: TOKEN })).toEqual(notFound);
  expect(await retireTool(deps, outsider.auth, { toolId: tool.id })).toEqual(notFound);

  expect((await listTools(deps, owner.auth)).ok && (await accessOf(deps, owner.auth, tool.id))).toEqual({
    create_issue: "write",
    get_issue: "read",
    list_issues: "read",
  });
});

// fails if: the audience points to a Collection of another workspace, or a Collection of the workspace is refused
it("the audience takes a Collection of the workspace and refuses one of another workspace", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const outsider = await ownerOfNewWorkspace(deps, grace, "Globex");
  const ours = await createCollection(deps, owner.auth, { name: "Product", items: [] });
  const theirs = await createCollection(deps, outsider.auth, { name: "Secret", items: [] });
  if (!ours.ok || !theirs.ok) throw new Error("no Collection");

  const refused = await createTool(deps, owner.auth, { ...linearTool, audienceCollectionId: theirs.value.id });
  const tool = await createdLinear(deps, owner.auth, ours.value.id);
  const moved = await changeToolAudience(deps, owner.auth, { toolId: tool.id, audienceCollectionId: theirs.value.id });

  expect(refused).toEqual({ ok: false, error: { code: "audience_not_found" } });
  expect(moved).toEqual({ ok: false, error: { code: "audience_not_found" } });
  expect(tool.audience).toEqual({ collectionId: ours.value.id, name: "Product" });
  const widened = await changeToolAudience(deps, owner.auth, { toolId: tool.id, audienceCollectionId: null });
  expect(widened.ok && widened.value.audience).toBe(null);
});

// fails if: classifying an operation the Tool does not have passes in silence, or changes the others
it("classifying an operation the Tool does not have is refused and changes nothing", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);

  const marked = await classifyToolOperations(deps, owner.auth, {
    toolId: tool.id,
    operations: [
      { name: "list_issues", access: "off" },
      { name: "drop_database", access: "read" },
    ],
  });

  expect(marked).toEqual({ ok: false, error: { code: "tool_operation_not_found" } });
  expect((await accessOf(deps, owner.auth, tool.id)).list_issues).toBe("read");
});

// fails if: a retired Tool is still listed or read, its token stays in the vault, or the log of audit misses a step
it("an Owner retires a Tool: it leaves the list, its token leaves the vault, and each step is in the log of audit", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, linearOperations);
  // A second between steps: the log of audit is read in the order of its instants.
  let instant = Date.parse("2026-01-01T00:00:00.000Z");
  const tick = () => {
    instant += 1000;
    return new Date(instant);
  };
  const deps = makeTestDeps({ toolServer, clock: { now: tick } });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const replaced = await replaceToolToken(deps, owner.auth, { toolId: tool.id, token: TOKEN });
  expect(replaced.ok).toBe(true);

  const retired = await retireTool(deps, owner.auth, { toolId: tool.id });

  expect(retired).toEqual({ ok: true, value: undefined });
  expect(await listTools(deps, owner.auth)).toEqual({ ok: true, value: [] });
  expect(await getTool(deps, owner.auth, { toolId: tool.id })).toEqual({
    ok: false,
    error: { code: "tool_not_found" },
  });
  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await listToolEntries(deps.db, owner.auth, tool.id)).toEqual([
    { type: "tool.created", actorId: owner.auth.userId },
    { type: "tool.token_replaced", actorId: owner.auth.userId },
    { type: "tool.retired", actorId: owner.auth.userId },
  ]);
  expect(deps.logger.lines.map((line) => line.msg).filter((msg) => String(msg).startsWith("tool "))).toEqual([
    "tool created",
    "tool token replaced",
    "tool retired",
  ]);
});

// fails if: removing a Connection by id reaches a Tool's Connection, retiring its token while the Tool stays listed
it("a Tool's Connection is not removed as a Connection: not found, and the Tool keeps its token", async () => {
  const { deps } = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  // The id nothing answers with: the Tool shows its own, never its Connection's.
  const { rows } = await testWorker().db.$client.query<{ connection_id: string }>(
    "select connection_id::text from tool where id = $1",
    [tool.id],
  );
  const connectionId = rows[0]?.connection_id ?? "";

  const removed = await removeConnection(deps, owner.auth, connectionId);

  expect(removed).toEqual({ ok: false, error: { code: "connection_not_found" } });
  expect((await getTool(deps, owner.auth, { toolId: tool.id })).ok).toBe(true);
  const credential = deps.connectionCredentials.credentials.find((each) => each.workspaceId === owner.auth.workspaceId);
  expect(credential && deps.connectionCredentials.tokenOf(credential.id)).toBe(TOKEN);
});
