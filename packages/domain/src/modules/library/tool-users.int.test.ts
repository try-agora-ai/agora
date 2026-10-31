import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { archiveAgent, createAgent, editAgent } from "../agents/index.ts";
import { createTool } from "./create-tool.ts";
import { listToolUsers } from "./tool-users.ts";

// #429: a Tool's "Used by", the agents whose current version has it, for whoever manages the Tools.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };
const LINEAR = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";
const fields = (name: string) => ({
  name,
  description: "",
  instructions: "Answer in one sentence.",
  model: "test-small",
});

function withLinear() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, [
    { name: "list_issues", description: "List issues", inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  return makeTestDeps({ toolServer });
}

type TestDeps = ReturnType<typeof withLinear>;

async function linearOf(deps: TestDeps, auth: AuthContext): Promise<string> {
  const created = await createTool(deps, auth, {
    name: "Linear",
    serverUrl: LINEAR,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function agentWith(deps: TestDeps, auth: AuthContext, name: string, toolIds: string[]): Promise<string> {
  const created = await createAgent(deps, auth, { ...fields(name), toolIds });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

const named = (result: Awaited<ReturnType<typeof listToolUsers>>) =>
  result.ok ? result.value.map(({ name, archived }) => ({ name, archived })) : result.error.code;

// fails if: Used by leaves out an agent whose current version has the Tool, an archived one, or lists one that only had
// it in an older version, or one that never had it; or comes in another order than by name
it("lists the agents whose current version has the Tool, archived ones marked, by name", async () => {
  const deps = withLinear();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const toolId = await linearOf(deps, owner);
  await agentWith(deps, owner, "scout", [toolId]);
  await agentWith(deps, owner, "Atlas", [toolId]);
  const old = await agentWith(deps, owner, "Old Atlas", [toolId]);
  const dropped = await agentWith(deps, owner, "Dropped", [toolId]);
  await agentWith(deps, owner, "Without", []);
  await archiveAgent(deps, owner, old);
  await editAgent(deps, owner, dropped, { ...fields("Dropped"), toolIds: [] });

  expect(named(await listToolUsers(deps, owner, toolId))).toEqual([
    { name: "Atlas", archived: false },
    { name: "Old Atlas", archived: true },
    { name: "scout", archived: false },
  ]);
});

// fails if: a member, or someone of another workspace, learns a Tool exists or which agents have it
it("a member and another workspace get the Tool as not found", async () => {
  const deps = withLinear();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const toolId = await linearOf(deps, owner.auth);
  await agentWith(deps, owner.auth, "Atlas", [toolId]);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const outsider = await ownerOfNewWorkspace(deps, zed, "Globex");

  expect(named(await listToolUsers(deps, member.auth, toolId))).toBe("tool_not_found");
  expect(named(await listToolUsers(deps, outsider.auth, toolId))).toBe("tool_not_found");
});

// fails if: a Tool no agent has answers anything but an empty list
it("a Tool no agent has is used by none", async () => {
  const deps = withLinear();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const toolId = await linearOf(deps, owner);

  expect(named(await listToolUsers(deps, owner, toolId))).toEqual([]);
});
