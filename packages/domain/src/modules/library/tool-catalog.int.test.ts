import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { refuseToolToken } from "../../testing/tools.ts";
import { completeToolOAuth, listToolCatalog, listTools, startToolOAuth, startToolReconnection } from "./index.ts";
import { TOOL_CATALOG } from "./tool-catalog.ts";

// #623: the catalog of remote MCP servers "Add tool" offers, each connected by signing in with the way it needs (ADR-0077),
// against the servers faked in memory and the vault faked in memory.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const TOKEN = "oauth-access-token-1";
const clientOf = (id: string) => ({
  clientId: `agora-${id}`,
  clientSecret: "registered-secret",
  tokenEndpointAuthMethod: "client_secret_post" as const,
  issuer: `https://auth.${id}.test`,
});
const OPERATION = { name: "search", description: null, inputSchema: { type: "object" }, readOnlyHint: true };

/** Every server of the catalog, answering the token the sign-in grants; the operator registered GitHub's and Asana's. */
function withCatalog(registered: string[] = ["github", "asana"]) {
  const toolServer = new FakeToolServer();
  for (const entry of TOOL_CATALOG) toolServer.serve(entry.serverUrl, TOKEN, [OPERATION]);
  const toolCatalogClients = TOOL_CATALOG.filter((entry) => registered.includes(entry.id)).map((entry) => ({
    serverUrl: entry.serverUrl,
    client: clientOf(entry.id),
  }));
  return makeTestDeps({ toolServer, toolCatalogClients });
}

async function connect(
  deps: ReturnType<typeof makeTestDeps>,
  owner: AuthContext,
  entry: { name: string; serverUrl: string },
) {
  const started = await startToolOAuth(deps, owner, {
    name: entry.name,
    serverUrl: entry.serverUrl,
    audienceCollectionId: null,
  });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, TOKEN);
  return completeToolOAuth(deps, owner, back);
}

// fails if: an entry is not connected, or is authorized without the client it needs or with one it must not have
it("each entry of the catalog connects by signing in, with the operator's client only where the server needs one", async () => {
  const deps = withCatalog();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const connected = [];
  for (const entry of TOOL_CATALOG) connected.push([entry.id, (await connect(deps, owner.auth, entry)).ok]);

  expect(connected).toEqual(TOOL_CATALOG.map((entry) => [entry.id, true]));
  expect(deps.connectionCredentials.mcpAuthorizations.map((each) => each.client?.clientId ?? null)).toEqual([
    null,
    "agora-github",
    null,
    null,
    "agora-asana",
    null,
    null,
    null,
  ]);
});

// fails if: an entry installed does not show its Tool and state, or one without the client it needs shows as available
it("the catalog shows the Tool of an installed entry, Connected or to Reconnect, and which entries need a client", async () => {
  const deps = withCatalog([]);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const linear = TOOL_CATALOG.find((entry) => entry.id === "linear");
  const notion = TOOL_CATALOG.find((entry) => entry.id === "notion");
  if (!linear || !notion) throw new Error("the catalog lost Linear or Notion");
  const linearTool = await connect(deps, owner.auth, linear);
  const notionTool = await connect(deps, owner.auth, notion);
  if (!linearTool.ok || !notionTool.ok) throw new Error("not connected");
  await refuseToolToken(deps, owner.auth, notionTool.value.toolId);

  const catalog = await listToolCatalog(deps, owner.auth);

  expect(catalog.ok && catalog.value.map((item) => [item.id, item.available, item.tool])).toEqual([
    ["linear", true, { id: linearTool.value.toolId, needsReconnecting: false, authMethod: "oauth" }],
    ["github", false, null],
    ["notion", true, { id: notionTool.value.toolId, needsReconnecting: true, authMethod: "oauth" }],
    ["atlassian", true, null],
    ["asana", false, null],
    ["gitlab", true, null],
    ["intercom", true, null],
    ["supabase", true, null],
  ]);
});

// fails if: a member reads the catalog, or an Owner sees the Tools of another workspace as installed
it("a member is refused the catalog, and an Owner of another workspace sees nothing installed", async () => {
  const deps = withCatalog();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const linear = TOOL_CATALOG[0];
  if (!linear) throw new Error("empty catalog");
  await connect(deps, owner.auth, linear);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, { ...grace, subject: "google-tess", email: "tess@globex.test" });

  const asMember = await listToolCatalog(deps, member.auth);
  const asOutsider = await listToolCatalog(deps, outsider.auth);

  expect(asMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(asOutsider.ok && asOutsider.value.every((item) => item.tool === null)).toBe(true);
});

// fails if: leaving the catalog hides a Tool already connected to the server, or refuses reconnecting it (#892)
it("a Tool already on a server the catalog stopped offering stays listed and reconnects", async () => {
  const canva = "https://mcp.canva.com/mcp";
  const toolServer = new FakeToolServer();
  toolServer.serve(canva, TOKEN, [OPERATION]);
  const deps = makeTestDeps({ toolServer });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const connected = await connect(deps, owner.auth, { name: "Canva", serverUrl: canva });
  if (!connected.ok) throw new Error(connected.error.code);

  const catalog = await listToolCatalog(deps, owner.auth);
  const listed = await listTools(deps, owner.auth);
  const reconnection = await startToolReconnection(deps, owner.auth, { toolId: connected.value.toolId });

  expect(catalog.ok && catalog.value.some((item) => item.serverUrl === canva)).toBe(false);
  expect(listed.ok && listed.value.map((tool) => [tool.id, tool.name])).toEqual([[connected.value.toolId, "Canva"]]);
  expect(reconnection.ok).toBe(true);
});
