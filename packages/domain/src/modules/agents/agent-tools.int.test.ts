import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createTool, retireTool } from "../library/index.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { restoreAgent } from "./restore-agent.ts";

// #384 (P8): the Tools of an agent are part of its configuration, in the agent version.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const LINEAR = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";

const atlas = {
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Answer in one sentence.",
  model: "test-small",
};

function withLinear() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, [
    { name: "list_issues", description: "List issues", inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  return makeTestDeps({ toolServer });
}

type TestDeps = ReturnType<typeof withLinear>;

async function linearOf(deps: TestDeps, auth: AuthContext, name = "Linear"): Promise<string> {
  const created = await createTool(deps, auth, {
    name,
    serverUrl: LINEAR,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function ownerWithAtlas(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);
  return { owner: owner.auth, agentId: created.value.id };
}

// fails if: the Tools are not saved in a new version, or the catalog does not show them
it("choosing a Tool creates a version with it, and the agent shows it", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const toolId = await linearOf(deps, owner);

  const edited = await editAgent(deps, owner, agentId, { ...atlas, toolIds: [toolId] });

  expect(edited.ok && { version: edited.value.version, tools: edited.value.tools }).toEqual({
    version: 2,
    tools: [{ id: toolId, name: "Linear" }],
  });
  const read = await getAgent(deps, owner, agentId);
  expect(read.ok && read.value.tools).toEqual([{ id: toolId, name: "Linear" }]);
});

// fails if: an edit that leaves the Tools out drops them, or saving the same Tools writes a version
it("an edit without the Tools keeps them, and the same Tools again change nothing", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const toolId = await linearOf(deps, owner);
  await editAgent(deps, owner, agentId, { ...atlas, toolIds: [toolId] });

  const renamed = await editAgent(deps, owner, agentId, { ...atlas, name: "Analyst" });
  const again = await editAgent(deps, owner, agentId, { ...atlas, name: "Analyst", toolIds: [toolId] });

  expect(renamed.ok && { version: renamed.value.version, tools: renamed.value.tools }).toEqual({
    version: 3,
    tools: [{ id: toolId, name: "Linear" }],
  });
  expect(again.ok && again.value.version).toBe(3);
});

// fails if: removing every Tool is taken as "keep them"
it("an empty list of Tools removes them in a new version", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const toolId = await linearOf(deps, owner);
  await editAgent(deps, owner, agentId, { ...atlas, toolIds: [toolId] });

  const edited = await editAgent(deps, owner, agentId, { ...atlas, toolIds: [] });

  expect(edited.ok && { version: edited.value.version, tools: edited.value.tools }).toEqual({ version: 3, tools: [] });
});

// fails if: an agent can be given a Tool of another workspace, or a retired one
it("a Tool of another workspace, or a retired one, is refused and no version is written", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const other = await ownerOfNewWorkspace(deps, bob);
  const theirs = await linearOf(deps, other.auth);
  const retired = await linearOf(deps, owner, "Old Linear");
  const retiredOk = await retireTool(deps, owner, { toolId: retired });
  if (!retiredOk.ok) throw new Error(retiredOk.error.code);
  // ADR-0168: connecting "Old Linear" gave Atlas a version with it; the refused edits below write none.
  const before = await getAgent(deps, owner, agentId);

  const foreign = await editAgent(deps, owner, agentId, { ...atlas, toolIds: [theirs] });
  const gone = await editAgent(deps, owner, agentId, { ...atlas, toolIds: [retired] });
  const created = await createAgent(deps, owner, { ...atlas, name: "Scout", toolIds: [theirs] });

  expect([foreign, gone, created].map((result) => !result.ok && result.error.code)).toEqual([
    "tool_not_found",
    "tool_not_found",
    "tool_not_found",
  ]);
  const read = await getAgent(deps, owner, agentId);
  expect(read.ok && { version: read.value.version, tools: read.value.tools }).toEqual({
    version: before.ok ? before.value.version : -1,
    tools: [],
  });
});

// fails if: a retired Tool still shows on the agent, as if it still had it
it("a Tool retired after it was chosen no longer shows on the agent", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const toolId = await linearOf(deps, owner);
  await createAgent(deps, owner, { ...atlas, name: "Scout", toolIds: [toolId] });
  await editAgent(deps, owner, agentId, { ...atlas, toolIds: [toolId] });

  const retired = await retireTool(deps, owner, { toolId });
  if (!retired.ok) throw new Error(retired.error.code);

  const read = await getAgent(deps, owner, agentId);
  expect(read.ok && read.value.tools).toEqual([]);
});

// fails if: restoring under a new name writes a version without the Tools of the one it renames
it("restoring under a new name keeps the agent's Tools", async () => {
  const deps = withLinear();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const toolId = await linearOf(deps, owner);
  await editAgent(deps, owner, agentId, { ...atlas, toolIds: [toolId] });
  const archived = await archiveAgent(deps, owner, agentId);
  if (!archived.ok) throw new Error(archived.error.code);

  const restored = await restoreAgent(deps, owner, agentId, { name: "Atlas Two" });

  expect(restored.ok && { version: restored.value.version, tools: restored.value.tools }).toEqual({
    version: 3,
    tools: [{ id: toolId, name: "Linear" }],
  });
});
