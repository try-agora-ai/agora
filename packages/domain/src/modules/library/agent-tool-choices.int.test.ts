import { expect, it } from "vitest";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { setAgentPermission } from "../identity/index.ts";
import { listAgentToolChoices } from "./agent-tool-choices.ts";
import { createCollection } from "./create-collection.ts";
import { createTool } from "./create-tool.ts";
import { retireTool } from "./retire-tool.ts";

// #390 (P8): whoever edits an agent picks its Tools among the workspace's, an Owner or not, and sees the audience of
// each; never the token nor the operations.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const tess = { subject: "google-tess", email: "tess@globex.test", name: "Tess" };
const LINEAR = "https://mcp.linear.test/mcp";
const DOCS = "https://mcp.docs.test/mcp";
const TOKEN = "lin_api_dedicated-account";

const operations: ToolServerOperation[] = [
  { name: "list_issues", description: null, inputSchema: { type: "object" }, readOnlyHint: true },
];

// Each Tool is created a minute after the one before, so "the oldest first" does not fall to the order of the ids.
function withServers() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, operations);
  toolServer.serve(DOCS, TOKEN, operations);
  let minutes = 0;
  return makeTestDeps({ toolServer, clock: { now: () => new Date(Date.UTC(2026, 0, 1, 0, minutes++)) } });
}

async function toolOf(
  deps: ReturnType<typeof makeTestDeps>,
  auth: Parameters<typeof createTool>[1],
  name: string,
  serverUrl: string,
  audienceCollectionId: string | null,
) {
  const created = await createTool(deps, auth, {
    name,
    serverUrl,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId,
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value;
}

// fails if: a person allowed to create agents cannot list the Tools, the audience is not named, or a retired Tool is
// offered
it("an Owner and a member allowed to create agents get the active Tools with their audience", async () => {
  const deps = withServers();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const allowed = await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  if (!allowed.ok) throw new Error(allowed.error.code);
  const product = await createCollection(deps, owner.auth, { name: "Product docs", items: [] });
  if (!product.ok) throw new Error(product.error.code);
  const linear = await toolOf(deps, owner.auth, "Linear", LINEAR, product.value.id);
  const docs = await toolOf(deps, owner.auth, "Docs search", DOCS, null);
  const gone = await toolOf(deps, owner.auth, "Old", DOCS, null);
  await retireTool(deps, owner.auth, { toolId: gone.id });

  const expected = [
    { id: linear.id, name: "Linear", serverUrl: LINEAR, audience: { name: "Product docs" } },
    { id: docs.id, name: "Docs search", serverUrl: DOCS, audience: null },
  ];
  expect(await listAgentToolChoices(deps, owner.auth)).toEqual({ ok: true, value: expected });
  expect(await listAgentToolChoices(deps, member.auth)).toEqual({ ok: true, value: expected });
});

// fails if: a member who cannot create agents learns the workspace's Tools, or a workspace sees another's
it("a member not allowed to create agents is refused, and another workspace sees none of the Tools", async () => {
  const deps = withServers();
  const owner = await ownerOfNewWorkspace(deps, ada);
  // #948: "not allowed" needs Governance on Owners only; a new workspace lets everyone create agents.
  await setCreationRule(deps, owner.auth, "agentCreation", "owners");
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, tess, "Globex");
  await toolOf(deps, owner.auth, "Linear", LINEAR, null);

  expect(await listAgentToolChoices(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await listAgentToolChoices(deps, outsider.auth)).toEqual({ ok: true, value: [] });
});
