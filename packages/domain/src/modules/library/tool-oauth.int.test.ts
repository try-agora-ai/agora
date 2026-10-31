import { afterEach, expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { linearTool, oauthLinearTool, toolServerFor } from "../../testing/tools.ts";
import {
  completeConnection,
  completeToolOAuth,
  getTool,
  listTools,
  replaceToolToken,
  startToolOAuth,
  startToolReconnection,
} from "./index.ts";

// #642 (ADR-0077): an Owner connects a Tool by the OAuth of its MCP server, against the fake Linear on the network and
// the vault faked in memory; the Run Worker's listing runs in this process (`makeTestDeps`).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const ACCESS_TOKEN = "oauth-access-token-1";
const CATALOG_CLIENT = {
  clientId: "agora-linear",
  clientSecret: "catalog-secret",
  tokenEndpointAuthMethod: "client_secret_post" as const,
  issuer: "https://auth.linear.test",
};

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/** The address as a catalog may write it (#622): the host in capitals and a slash at the end. */
function asCatalogWrites(serverUrl: string): string {
  const url = new URL(serverUrl);
  return `${url.protocol}//${url.host.toUpperCase()}${url.pathname}/`;
}

async function withLinear(options: { catalog?: boolean } = {}) {
  linear = await startFakeLinearMcpServer(ACCESS_TOKEN);
  const toolCatalogClients = options.catalog
    ? [{ serverUrl: asCatalogWrites(linear.url), client: CATALOG_CLIENT }]
    : [];
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear), toolCatalogClients }), linear };
}

// fails if: the return does not create the Tool, or creates it without the operations the server offers to the token
it("an Owner who authorizes at the server gets the Tool, connected by OAuth, with every operation Needs approval", async () => {
  const { deps, linear } = await withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const toolId = await oauthLinearTool(deps, owner.auth, linear, { token: ACCESS_TOKEN });

  const tool = await getTool(deps, owner.auth, { toolId });
  expect(tool.ok && tool.value.authMethod).toBe("oauth");
  expect(tool.ok && tool.value.operations.map((each) => [each.name, each.access])).toEqual([
    ["create_issue", "write"],
    ["get_issue", "write"],
    ["list_issues", "write"],
  ]);
  expect(linear.requests.filter((request) => !request.authorized).length).toBe(0);
});

// fails if: the API omits the catalog's client at the first authorization or at a reconnection (#622, #628)
it("the catalog's client goes with the authorization, at the first connection and at the reconnection", async () => {
  const { deps, linear } = await withLinear({ catalog: true });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await oauthLinearTool(deps, owner.auth, linear, { token: ACCESS_TOKEN });

  const reconnecting = await startToolReconnection(deps, owner.auth, { toolId });

  expect(reconnecting.ok).toBe(true);
  expect(deps.connectionCredentials.mcpAuthorizations.map((each) => each.client)).toEqual([
    CATALOG_CLIENT,
    CATALOG_CLIENT,
  ]);
});

// fails if: a token the server refuses at the return leaves a Tool or a credential behind
it("a token the server refuses at the return creates no Tool and keeps no credential", async () => {
  const { deps, linear } = await withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startToolOAuth(deps, owner.auth, {
    name: "Linear",
    serverUrl: linear.url,
    audienceCollectionId: null,
  });
  if (!started.ok) throw new Error(started.error.code);

  const completed = await completeToolOAuth(
    deps,
    owner.auth,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "a-token-the-server-refuses"),
  );

  expect(completed).toEqual({ ok: false, error: { code: "tool_token_refused" } });
  expect(await listTools(deps, owner.auth)).toEqual({ ok: true, value: [] });
  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: the return of a source takes a Tool's state, which then cannot complete the Tool
it("the return of a source does not take a Tool's state, which still creates the Tool", async () => {
  const { deps, linear } = await withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const started = await startToolOAuth(deps, owner.auth, {
    name: "Linear",
    serverUrl: linear.url,
    audienceCollectionId: null,
  });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approveMcp(started.value.authorizationUrl, ACCESS_TOKEN);

  const asSource = await completeConnection(deps, owner.auth, back);
  const asTool = await completeToolOAuth(deps, owner.auth, back);

  expect(asSource).toEqual({ ok: false, error: { code: "oauth_state_invalid" } });
  expect(asTool.ok && asTool.value.reconnected).toBe(false);
});

// fails if: a Tool of API key starts an OAuth it may not have, or a Tool of OAuth takes a pasted key over its tokens
it("a Tool of API key is not reconnected by OAuth, and a Tool of OAuth takes no new API key", async () => {
  const { deps, linear } = await withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const keyed = await linearTool(deps, owner.auth, linear, { token: ACCESS_TOKEN });
  const authorized = await oauthLinearTool(deps, owner.auth, linear, { token: ACCESS_TOKEN });

  const reconnecting = await startToolReconnection(deps, owner.auth, { toolId: keyed });
  const replacing = await replaceToolToken(deps, owner.auth, { toolId: authorized, token: ACCESS_TOKEN });

  expect(reconnecting).toEqual({ ok: false, error: { code: "tool_auth_method_mismatch" } });
  expect(replacing).toEqual({ ok: false, error: { code: "tool_auth_method_mismatch" } });
});

// fails if: a server naming another authorization server than the catalog's client's issuer gives a failure, not a refusal
it("a server whose authorization server is not the catalog client's issuer is refused, as an address that cannot be used", async () => {
  const { deps, linear } = await withLinear({ catalog: true });
  const owner = await ownerOfNewWorkspace(deps, ada);
  deps.connectionCredentials.mcpIssuer = "https://auth.elsewhere.test";

  const started = await startToolOAuth(deps, owner.auth, {
    name: "Linear",
    serverUrl: linear.url,
    audienceCollectionId: null,
  });

  expect(started).toEqual({ ok: false, error: { code: "tool_issuer_refused" } });
  // #623: the operator learns of it by the catalog's entry, never by the address (ADR-0063).
  const line = deps.logger.lines.find((candidate) => candidate.msg === "tool catalog client refused");
  expect([line?.catalogEntry, JSON.stringify(line).includes(linear.host)]).toEqual(["unknown", false]);
});
