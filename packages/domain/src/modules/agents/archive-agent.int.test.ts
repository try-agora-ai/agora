import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { findAgentVersion } from "./agents.repo.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { restoreAgent } from "./restore-agent.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const fields = (name: string) => ({ name, description: "", instructions: "Be brief.", model: "test-small" });

async function ownerWith(deps: TestDeps, name: string) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, fields(name));
  if (!created.ok) throw new Error(created.error.code);
  return { owner, agentId: created.value.id };
}

const tabs = async (deps: TestDeps, auth: Parameters<typeof listAgents>[1]) => {
  const { agents } = await listAgents(deps, auth);
  return {
    workspace: agents.filter((agent) => !agent.archived).map((agent) => agent.name),
    archived: agents.filter((agent) => agent.archived).map((agent) => agent.name),
  };
};

// fails if: archiving deletes the agent or leaves it among the active ones, or restoring does not bring it back
it("archiving moves the agent to Archived, and restoring brings it back as it was", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWith(deps, "Atlas");

  await archiveAgent(deps, owner.auth, agentId);
  expect(await tabs(deps, owner.auth)).toEqual({ workspace: [], archived: ["Atlas"] });

  await restoreAgent(deps, owner.auth, agentId, {});
  expect(await tabs(deps, owner.auth)).toEqual({ workspace: ["Atlas"], archived: [] });
  const atlas = await getAgent(deps, owner.auth, agentId);
  expect(atlas.ok && { version: atlas.value.version, archived: atlas.value.archived }).toEqual({
    version: 1,
    archived: false,
  });
  expect(
    deps.logger.lines
      .filter((line) => String(line.msg).startsWith("agent "))
      .map((line) => [line.msg, line.activeAgents]),
  ).toEqual([
    ["agent created", 1],
    ["agent archived", 0],
    ["agent restored", 1],
  ]);
});

// fails if: an archived agent keeps its name from others, or is restored onto a name another agent took
it("an archived agent frees its name; restoring after another took it asks for a new one", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWith(deps, "Atlas");
  await archiveAgent(deps, owner.auth, agentId);
  const newcomer = await createAgent(deps, owner.auth, fields("atlas"));
  expect(newcomer.ok).toBe(true);

  const plain = await restoreAgent(deps, owner.auth, agentId, {});
  const renamed = await restoreAgent(deps, owner.auth, agentId, { name: "Atlas Classic" });

  expect(plain).toEqual({ ok: false, error: { code: "agent_name_taken" } });
  expect(renamed.ok && { name: renamed.value.name, version: renamed.value.version }).toEqual({
    name: "Atlas Classic",
    version: 2,
  });
  expect((await findAgentVersion(deps.db, owner.auth, agentId, 1))?.name).toBe("Atlas");
  expect(await tabs(deps, owner.auth)).toEqual({ workspace: ["atlas", "Atlas Classic"], archived: [] });
});

// fails if: an archived agent can be changed while out of use
it("an archived agent is restored before it is edited", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWith(deps, "Atlas");
  await archiveAgent(deps, owner.auth, agentId);

  const edited = await editAgent(deps, owner.auth, agentId, { ...fields("Atlas"), instructions: "Changed." });

  expect(edited).toEqual({ ok: false, error: { code: "agent_archived" } });
});

// fails if: archiving or restoring twice writes or logs a second change
it("archiving an archived agent and restoring an active one change nothing", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWith(deps, "Atlas");

  await restoreAgent(deps, owner.auth, agentId, {});
  await archiveAgent(deps, owner.auth, agentId);
  const again = await archiveAgent(deps, owner.auth, agentId);

  expect(again.ok && again.value.archived).toBe(true);
  expect(deps.logger.lines.filter((line) => String(line.msg).startsWith("agent ")).map((line) => line.msg)).toEqual([
    "agent created",
    "agent archived",
  ]);
});
