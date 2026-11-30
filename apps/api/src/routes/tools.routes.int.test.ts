import {
  AgentResponse,
  CollectionResponse,
  fromPublicId,
  InviteSentResponse,
  MeResponse,
  Problem,
  ToolListResponse,
  ToolOperationChangesResponse,
  ToolResponse,
  ToolUsersResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { createMcpToolServer, refreshToolOperations } from "@agora/domain";
import {
  type FakeLinearMcpServer,
  makeTestDeps,
  refuseToolToken,
  signIn,
  startFakeLinearMcpServer,
} from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #382: an Owner binds a Tool to a remote MCP server through the API, with the real MCP client against a fake Linear on
// the network; the vault is faked in memory.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
// The canary (ADR-0014): a token nothing but the vault and the server may ever see.
const TOKEN = "lin_api_zzcanary-token-7f3a";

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
  // Names the test resolves itself: one to the private network, one to this machine.
  const names: Record<string, string> = { "linear.internal.test": "10.0.0.7", "loopback.internal.test": "127.0.0.1" };
  const toolServer = createMcpToolServer({
    allowedHosts: [linear.host],
    resolve: async (hostname) => (names[hostname] ? [names[hostname]] : []),
  });
  const deps = makeTestDeps({ toolServer });
  return { deps, app: createApp(deps), linear };
}

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return {
    session,
    workspaceId: fromPublicId("workspace", workspace.id) ?? "",
    userId: fromPublicId("user", me.user.id) ?? "",
  };
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

const linearBody = (url: string, audience: { collectionId: string } | null = null) => ({
  name: "Linear",
  serverUrl: url,
  token: TOKEN,
  accountName: "agora-bot@acme.test",
  audience,
});

async function createdTool(app: App, session: Headers, url: string) {
  return expectJson(await send(app, session, "POST", "/library/tools", linearBody(url)), 201, ToolResponse);
}

// fails if: the Tool is not created through the API, its operations are not classified by the hint and the verb
// (ADR-0168) with the hint apart, or the answer is not the contract's, with whether the Tool needs reconnecting (#390)
it("an Owner creates a Tool and reads it with its operations classified and the hint apart", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");

  const created = await createdTool(app, owner.session, linear.url);
  const listed = await expectJson(
    await app.request("/library/tools", { headers: owner.session }),
    200,
    ToolListResponse,
  );
  const read = await expectJson(
    await app.request(`/library/tools/${created.id}`, { headers: owner.session }),
    200,
    ToolResponse,
  );

  expect(read.operations.map(({ name, access, readOnlyHint }) => [name, access, readOnlyHint])).toEqual([
    ["create_issue", "write", false],
    ["get_issue", "read", true],
    ["list_issues", "read", true],
  ]);
  expect(read).toMatchObject({
    name: "Linear",
    serverUrl: linear.url,
    audience: null,
    account: { name: "agora-bot@acme.test" },
    connectedBy: { name: "Ada" },
    needsReconnecting: false,
    needsReconnectingSince: null,
  });
  expect(listed.tools.map((tool) => tool.id)).toEqual([created.id]);
});

// fails if (#1401): the prefix an Owner gives at creation is not the Tool's, one already taken is given twice, the
// suggestion drops the account, or a prefix with `__` (the separator of the operation) or capitals is kept
it("an Owner names the prefix of a Tool's actions at creation; one taken gets the next number", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");

  const suggested = await createdTool(app, owner.session, linear.url);
  const asked = await expectJson(
    await send(app, owner.session, "POST", "/library/tools", { ...linearBody(linear.url), prefix: "linear_ops" }),
    201,
    ToolResponse,
  );
  const taken = await expectJson(
    await send(app, owner.session, "POST", "/library/tools", { ...linearBody(linear.url), prefix: "linear_ops" }),
    201,
    ToolResponse,
  );
  const refused = await send(app, owner.session, "POST", "/library/tools", {
    ...linearBody(linear.url),
    prefix: "Linear__ops",
  });

  expect([suggested.prefix, asked.prefix, taken.prefix]).toEqual(["linear_acme", "linear_ops", "linear_ops_2"]);
  expect(refused.status).toBe(400);
});

// fails if: the list or the page of a Tool whose token a run's server refused does not carry the moment of the refusal
// (#405)
it("a Tool whose token was refused reads Needs reconnecting with the moment of the refusal", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const created = await createdTool(app, owner.session, linear.url);

  const auth = { userId: owner.userId, workspaceId: owner.workspaceId, role: "owner" as const };
  await refuseToolToken(deps, auth, fromPublicId("tool", created.id) ?? "");
  const listed = await expectJson(
    await app.request("/library/tools", { headers: owner.session }),
    200,
    ToolListResponse,
  );
  const read = await expectJson(
    await app.request(`/library/tools/${created.id}`, { headers: owner.session }),
    200,
    ToolResponse,
  );

  expect(
    listed.tools.map(({ needsReconnecting, needsReconnectingSince }) => [needsReconnecting, needsReconnectingSince]),
  ).toEqual([[true, "2026-01-01T00:00:00.000Z"]]);
  expect(read).toMatchObject({ needsReconnecting: true, needsReconnectingSince: "2026-01-01T00:00:00.000Z" });
});

// fails if: the Owner's class is not kept, or an operation the server starts offering with a sensitive verb arrives
// anything but sensitive after "Update list", whatever its hint (ADR-0168)
it("the Owner's class of list_issues persists, and a new delete_issue arrives sensitive after Update list", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const tool = await createdTool(app, owner.session, linear.url);

  const marked = await send(app, owner.session, "PUT", `/library/tools/${tool.id}/operations`, {
    operations: [{ name: "list_issues", access: "write" }],
  });
  await expectJson(marked, 200, ToolResponse);
  linear.addOperation("delete_issue", true);
  const updated = await expectJson(
    await send(app, owner.session, "POST", `/library/tools/${tool.id}/token`, { token: TOKEN }),
    200,
    ToolResponse,
  );

  expect(Object.fromEntries(updated.operations.map((each) => [each.name, each.access]))).toEqual({
    create_issue: "write",
    delete_issue: "sensitive",
    get_issue: "read",
    list_issues: "write",
  });
});

// fails if: the token comes back in any answer, is written to the API's database, or reaches its logs
it("the token appears in no answer of the API, in no row of its database and in no log line", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const answers: string[] = [];
  const keep = async (res: Response) => {
    answers.push(await res.clone().text());
    return res;
  };

  const tool = await expectJson(
    await keep(await send(app, owner.session, "POST", "/library/tools", linearBody(linear.url))),
    201,
    ToolResponse,
  );
  await keep(await app.request("/library/tools", { headers: owner.session }));
  await keep(await app.request(`/library/tools/${tool.id}`, { headers: owner.session }));
  await keep(await send(app, owner.session, "POST", `/library/tools/${tool.id}/token`, { token: TOKEN }));
  await keep(await send(app, owner.session, "POST", "/library/tools", { ...linearBody(linear.url), token: "x" }));
  await keep(
    await send(app, owner.session, "POST", "/library/tools", linearBody(`http://agora:${TOKEN}@${linear.host}/mcp`)),
  );

  expect(answers.filter((answer) => answer.includes("zzcanary"))).toEqual([]);
  const tables = await deps.db.$client.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  const rows: string[] = [];
  for (const { name } of tables.rows) {
    const found = await deps.db.$client.query<{ row: string }>(`select row_to_json(t)::text as row from "${name}" t`);
    rows.push(...found.rows.map((each) => each.row));
  }
  expect(rows.some((row) => row.includes("agora-bot@acme.test"))).toBe(true);
  expect(rows.filter((row) => row.includes("zzcanary"))).toEqual([]);
  expect(deps.logger.lines.filter((line) => JSON.stringify(line).includes("zzcanary"))).toEqual([]);
  expect(deps.logger.lines.filter((line) => JSON.stringify(line).includes(linear.host))).toEqual([]);
});

// fails if: an address that is not https on a public address opens a connection, the fake's included, or is not
// refused with tool_server_refused
it.each([
  { name: "plain http", url: (host: string) => `http://${host.replace("127.0.0.1", "localhost")}/mcp` },
  { name: "https://10.0.0.1", url: () => "https://10.0.0.1/mcp" },
  { name: "https://localhost", url: (host: string) => `https://${host.replace("127.0.0.1", "localhost")}/mcp` },
  { name: "a name that resolves to a private address", url: () => "https://linear.internal.test/mcp" },
  { name: "a name that resolves to this machine", url: () => "https://loopback.internal.test/mcp" },
])("$name is refused with tool_server_refused, and the server receives nothing", async ({ url }) => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");

  const res = await send(app, owner.session, "POST", "/library/tools", linearBody(url(linear.host)));

  expect((await expectJson(res, 422, Problem)).code).toBe("tool_server_refused");
  expect(linear.requests).toEqual([]);
  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: a token the server refuses is kept, or the Tool is created with it
it("a token the server refuses gives tool_token_refused and keeps nothing", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");

  const res = await send(app, owner.session, "POST", "/library/tools", { ...linearBody(linear.url), token: "lin_x" });

  expect((await expectJson(res, 422, Problem)).code).toBe("tool_token_refused");
  expect(deps.connectionCredentials.credentials).toEqual([]);
  const listed = await expectJson(
    await app.request("/library/tools", { headers: owner.session }),
    200,
    ToolListResponse,
  );
  expect(listed.tools).toEqual([]);
});

const routesOf = (toolId: string) =>
  [
    ["POST", "/library/tools", undefined],
    ["GET", "/library/tools", undefined],
    ["GET", `/library/tools/${toolId}`, undefined],
    ["GET", `/library/tools/${toolId}/agents`, undefined],
    ["GET", `/library/tools/${toolId}/changes`, undefined],
    ["PUT", `/library/tools/${toolId}/audience`, { audience: null }],
    ["PUT", `/library/tools/${toolId}/operations`, { operations: [{ name: "list_issues", access: "off" }] }],
    ["POST", `/library/tools/${toolId}/token`, { token: TOKEN }],
    ["DELETE", `/library/tools/${toolId}`, undefined],
  ] as const;

// fails if: a Tool's Used by does not name the agents whose current version has it, archived ones marked, or names
// one that never had it (#429)
it("an Owner reads which agents have the Tool", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const tool = await createdTool(app, owner.session, linear.url);
  const agent = async (name: string, toolIds: string[]) => {
    const body = { name, description: "", instructions: "Answer in one sentence.", model: "test-small", toolIds };
    return expectJson(await send(app, owner.session, "POST", "/agents", body), 201, AgentResponse);
  };
  const atlas = await agent("Atlas", [tool.id]);
  const old = await agent("Old Atlas", [tool.id]);
  await agent("Without", []);
  await send(app, owner.session, "POST", `/agents/${old.id}/archive`);

  const used = await expectJson(
    await app.request(`/library/tools/${tool.id}/agents`, { headers: owner.session }),
    200,
    ToolUsersResponse,
  );
  expect(used.agents).toEqual([
    { id: atlas.id, name: "Atlas", archived: false },
    { id: old.id, name: "Old Atlas", archived: true },
  ]);
});

// fails if: the Owner cannot read what the daily refresh changed in the Tool's list, or reads it in another shape (#1407)
it("an Owner reads the operation the daily refresh found new on the server", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const tool = await createdTool(app, owner.session, linear.url);
  const changes = () => app.request(`/library/tools/${tool.id}/changes`, { headers: owner.session });
  expect((await expectJson(await changes(), 200, ToolOperationChangesResponse)).changes).toEqual([]);
  linear.addOperation("archive_issue", false);

  await refreshToolOperations({ ...deps, toolTokens: deps.toolTokens });

  const read = await expectJson(await changes(), 200, ToolOperationChangesResponse);
  expect(read.changes).toEqual([
    {
      operation: "archive_issue",
      change: "added",
      before: null,
      // ADR-0168: archive is a sensitive verb.
      after: expect.objectContaining({ access: "sensitive" }),
      at: "2026-01-01T00:00:00.000Z",
    },
  ]);
});

// fails if: a member of the workspace gets anything but 404 from a route of the Tools, or changes the Tool
it("a member gets 404 from every route of the Tools, and the Tool stays as it was", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner.session, grace);
  const tool = await createdTool(app, owner.session, linear.url);
  const requestsBefore = linear.requests.length;

  for (const [method, path, body] of routesOf(tool.id)) {
    const res = await send(
      app,
      member,
      method,
      path,
      method === "POST" && body === undefined ? linearBody(linear.url) : body,
    );
    expect([method, path, res.status, (await Problem.parseAsync(await res.json())).code]).toEqual([
      method,
      path,
      404,
      "not_found",
    ]);
  }

  expect(linear.requests.length).toBe(requestsBefore);
  const read = await expectJson(
    await app.request(`/library/tools/${tool.id}`, { headers: owner.session }),
    200,
    ToolResponse,
  );
  expect(read.operations.find((each) => each.name === "list_issues")?.access).toBe("read");
});

// fails if: an Owner of another workspace sees or changes a Tool that is not theirs
it("an Owner of another workspace neither sees nor changes the Tool", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const tool = await createdTool(app, owner.session, linear.url);

  const listed = await expectJson(
    await app.request("/library/tools", { headers: outsider.session }),
    200,
    ToolListResponse,
  );
  expect(listed.tools).toEqual([]);
  for (const [method, path, body] of routesOf(tool.id).filter(([, path]) => path !== "/library/tools")) {
    const res = await send(app, outsider.session, method, path, body);
    expect([method, path, res.status]).toEqual([method, path, 404]);
  }

  const read = await expectJson(
    await app.request(`/library/tools/${tool.id}`, { headers: owner.session }),
    200,
    ToolResponse,
  );
  expect(read.operations.find((each) => each.name === "list_issues")?.access).toBe("read");
});

// fails if: the audience takes a Collection of another workspace, or refuses one of the workspace
it("the audience takes only a Collection of the same workspace", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const outsider = await ownerOf(app, deps, tess, "Globex");
  const collection = async (session: Headers, name: string) =>
    expectJson(await send(app, session, "POST", "/collections", { name, items: [] }), 201, CollectionResponse);
  const ours = await collection(owner.session, "Product");
  const theirs = await collection(outsider.session, "Secret");

  const refused = await send(
    app,
    owner.session,
    "POST",
    "/library/tools",
    linearBody(linear.url, { collectionId: theirs.id }),
  );
  const created = await expectJson(
    await send(app, owner.session, "POST", "/library/tools", linearBody(linear.url, { collectionId: ours.id })),
    201,
    ToolResponse,
  );
  const moved = await send(app, owner.session, "PUT", `/library/tools/${created.id}/audience`, {
    audience: { collectionId: theirs.id },
  });

  expect((await expectJson(refused, 422, Problem)).code).toBe("validation_failed");
  expect((await expectJson(moved, 422, Problem)).code).toBe("validation_failed");
  expect(created.audience).toEqual({ collectionId: ours.id, name: "Product" });
  const widened = await expectJson(
    await send(app, owner.session, "PUT", `/library/tools/${created.id}/audience`, { audience: null }),
    200,
    ToolResponse,
  );
  expect(widened.audience).toBe(null);
});

// fails if: a retired Tool is still listed or read, or its token stays in the vault
it("an Owner retires a Tool: 204, it leaves the list, and its token leaves the vault", async () => {
  const { deps, app, linear } = await withLinear();
  const owner = await ownerOf(app, deps, ada, "Acme");
  const tool = await createdTool(app, owner.session, linear.url);

  const retired = await send(app, owner.session, "DELETE", `/library/tools/${tool.id}`);

  expect(retired.status).toBe(204);
  expect((await app.request(`/library/tools/${tool.id}`, { headers: owner.session })).status).toBe(404);
  const listed = await expectJson(
    await app.request("/library/tools", { headers: owner.session }),
    200,
    ToolListResponse,
  );
  expect(listed.tools).toEqual([]);
  expect(deps.connectionCredentials.credentials).toEqual([]);
});
