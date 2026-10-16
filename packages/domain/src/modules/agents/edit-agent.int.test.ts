import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { findAgentVersion } from "./agents.repo.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const atlas = {
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Answer in three bullet points.",
  model: "test-small",
};

// fails if: editing rewrites version 1 instead of adding version 2, or the agent keeps pointing at version 1
it("editing the instructions creates version 2 and leaves version 1 as it was", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);

  const edited = await editAgent(deps, owner.auth, created.value.id, {
    ...atlas,
    instructions: "Answer in one sentence.",
  });

  expect(edited.ok && edited.value.version).toBe(2);
  const current = await getAgent(deps, owner.auth, created.value.id);
  expect(current.ok && { version: current.value.version, instructions: current.value.instructions }).toEqual({
    version: 2,
    instructions: "Answer in one sentence.",
  });
  const first = await findAgentVersion(deps.db, owner.auth, created.value.id, 1);
  expect(first && { name: first.name, instructions: first.instructions, model: first.model }).toEqual({
    name: "Atlas",
    instructions: "Answer in three bullet points.",
    model: "test-small",
  });
});

async function ownerWithAtlas(deps: ReturnType<typeof makeTestDeps>) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createAgent(deps, owner.auth, atlas);
  if (!created.ok) throw new Error(created.error.code);
  return { owner, agentId: created.value.id };
}

// fails if: saving the same fields writes a version
it("saving without a change creates no version", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWithAtlas(deps);

  const saved = await editAgent(deps, owner.auth, agentId, atlas);

  expect(saved.ok && saved.value.version).toBe(1);
  expect(await findAgentVersion(deps.db, owner.auth, agentId, 2)).toBeUndefined();
  expect(deps.logger.lines.filter((line) => line.msg === "agent edited")).toEqual([]);
});

// fails if: renaming rewrites the old version's name, or the catalog keeps showing the old name
it("renaming creates a version; the previous one keeps the old name and the agent shows the new one", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWithAtlas(deps);

  const renamed = await editAgent(deps, owner.auth, agentId, { ...atlas, name: "Análise de Mercado" });

  expect(renamed.ok && { name: renamed.value.name, version: renamed.value.version }).toEqual({
    name: "Análise de Mercado",
    version: 2,
  });
  expect((await findAgentVersion(deps.db, owner.auth, agentId, 1))?.name).toBe("Atlas");
  expect((await findAgentVersion(deps.db, owner.auth, agentId, 2))?.name).toBe("Análise de Mercado");
  const line = deps.logger.lines.find((candidate) => candidate.msg === "agent edited");
  expect(line && { version: line.version, renamed: line.renamed }).toEqual({ version: 2, renamed: true });
});

// fails if: names are compared with their capitals, or an agent cannot change the capitals of its own name
it("a name another agent has, in other capitals, is taken; the agent's own name in other capitals is not", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWithAtlas(deps);
  const other = await createAgent(deps, owner.auth, { ...atlas, name: "Scout" });
  if (!other.ok) throw new Error(other.error.code);

  const duplicate = await createAgent(deps, owner.auth, { ...atlas, name: "ATLAS" });
  const renamedOnto = await editAgent(deps, owner.auth, other.value.id, { ...atlas, name: "atlas" });
  const ownCapitals = await editAgent(deps, owner.auth, agentId, { ...atlas, name: "ATLAS" });

  expect(duplicate).toEqual({ ok: false, error: { code: "agent_name_taken" } });
  expect(renamedOnto).toEqual({ ok: false, error: { code: "agent_name_taken" } });
  expect(ownCapitals.ok && { name: ownCapitals.value.name, version: ownCapitals.value.version }).toEqual({
    name: "ATLAS",
    version: 2,
  });
});

// fails if: two agents with the same name can be created at the same time (the check alone is not enough)
it("ten simultaneous creations with the same name leave one agent", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const results = await Promise.all(Array.from({ length: 10 }, () => createAgent(deps, owner.auth, atlas)));

  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.filter((result) => !result.ok).map((result) => !result.ok && result.error.code)).toEqual(
    Array.from({ length: 9 }, () => "agent_name_taken"),
  );
});

// fails if: two simultaneous edits both become version 2, or one of them is lost
it("five simultaneous edits become versions 2 to 6", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWithAtlas(deps);

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      editAgent(deps, owner.auth, agentId, { ...atlas, instructions: `Edit ${index}` }),
    ),
  );

  expect(results.map((result) => result.ok && result.value.version).sort()).toEqual([2, 3, 4, 5, 6]);
  const current = await getAgent(deps, owner.auth, agentId);
  expect(current.ok && current.value.version).toBe(6);
});

// fails if: a model outside the providers' list is saved
it("a model no provider lists is refused when creating and when editing", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await ownerWithAtlas(deps);

  const created = await createAgent(deps, owner.auth, { ...atlas, name: "Scout", model: "gpt-imaginary" });
  const edited = await editAgent(deps, owner.auth, agentId, { ...atlas, model: "gpt-imaginary" });

  expect(created).toEqual({ ok: false, error: { code: "model_not_supported" } });
  expect(edited).toEqual({ ok: false, error: { code: "model_not_supported" } });
  const current = await getAgent(deps, owner.auth, agentId);
  expect(current.ok && current.value.model).toEqual({ id: "test-small", name: "Test small" });
});

// fails if: a stored version can be changed or deleted by any path, SQL included
it("the database refuses to change or delete a version", async () => {
  const deps = makeTestDeps();
  const { agentId } = await ownerWithAtlas(deps);

  await expect(
    deps.db.$client.query("update agent_version set instructions = 'x' where agent_id = $1", [agentId]),
  ).rejects.toThrow(/agent_version only receives inserts: UPDATE refused/);
  await expect(deps.db.$client.query("delete from agent_version where agent_id = $1", [agentId])).rejects.toThrow(
    /agent_version only receives inserts: DELETE refused/,
  );
});
