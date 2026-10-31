import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { archiveSkill, createSkill } from "../library/index.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";

// #644: the editor of an agent turns its Skills on and off; they are part of the agent version, as its Tools.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

async function skillOf(deps: TestDeps, auth: Parameters<typeof createSkill>[1], name: string) {
  const created = await createSkill(deps, auth, {
    name,
    description: "",
    whenToUse: "Use when asked.",
    instructions: "Be brief.",
    collectionIds: [],
    toolIds: [],
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

// fails if: a Skill is not saved in a new version, an edit without Skills drops them, or an empty list keeps them
it("an agent is given a Skill, keeps it on an edit without Skills, and loses it with an empty list", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const skillId = await skillOf(deps, owner.auth, "Research");
  const agent = await createAgent(deps, owner.auth, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);

  const given = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, skillIds: [skillId] });
  const kept = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, instructions: "Answer in French." });
  const removed = await editAgent(deps, owner.auth, agent.value.id, { ...ATLAS, skillIds: [] });

  expect(given.ok && [given.value.version, given.value.skills]).toEqual([
    2,
    [{ id: skillId, name: "Research", archived: false }],
  ]);
  expect(kept.ok && kept.value.skills.map((skill) => skill.id)).toEqual([skillId]);
  expect(removed.ok && [removed.value.version, removed.value.skills]).toEqual([4, []]);
});

// fails if: an archived Skill can be newly chosen, or an agent that had it loses it when saved
it("an archived Skill cannot be newly chosen, and an agent that has it keeps it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const skillId = await skillOf(deps, owner.auth, "Research");
  const holder = await createAgent(deps, owner.auth, { ...ATLAS, skillIds: [skillId] });
  if (!holder.ok) throw new Error(holder.error.code);
  await archiveSkill(deps, owner.auth, skillId);

  const newcomer = await createAgent(deps, owner.auth, { ...ATLAS, name: "Scout", skillIds: [skillId] });
  const resaved = await editAgent(deps, owner.auth, holder.value.id, {
    ...ATLAS,
    instructions: "Answer in French.",
    skillIds: [skillId],
  });

  expect(newcomer).toEqual({ ok: false, error: { code: "skill_not_found" } });
  expect(resaved.ok && resaved.value.skills).toEqual([{ id: skillId, name: "Research", archived: true }]);
});

// fails if: an agent is given a Skill of another workspace
it("a Skill of another workspace is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, bob, "Globex");
  const theirs = await skillOf(deps, other.auth, "Theirs");

  const created = await createAgent(deps, owner.auth, { ...ATLAS, skillIds: [theirs] });

  expect(created).toEqual({ ok: false, error: { code: "skill_not_found" } });
});
