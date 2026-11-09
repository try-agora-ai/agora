import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { listAgentSkillChoices } from "./agent-skill-choices.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "./agora-skills.ts";
import { archiveSkill } from "./archive-skill.ts";
import { createSkill } from "./create-skill.ts";
import { editSkill } from "./edit-skill.ts";
import { getSkill } from "./get-skill.ts";
import { listSkills } from "./list-skills.ts";
import { restoreSkill } from "./restore-skill.ts";

// #766, ADR-0083: a Skill of origin Agora is written in Agora's code, the same in every workspace; an Owner reads it
// and never edits nor archives it, and it is no choice of an agent of the workspace.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const notFound = { ok: false, error: { code: "skill_not_found" } };

// fails if: an Owner of any workspace does not read "Agora help" as Agora wrote it, or reads it as one of theirs
it("an Owner of any workspace reads Agora help, of origin Agora, and their own Skills are of origin workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, bob, "Globex");
  await createSkill(deps, owner.auth, {
    name: "Customer research",
    description: "",
    whenToUse: "Use when asked.",
    instructions: "Quote the customer.",
    toolIds: [],
  });

  const listed = await listSkills(deps, owner.auth);

  expect(listed.ok && listed.value.map((skill) => [skill.name, skill.origin])).toEqual([
    ["Agora help", "agora"],
    ["Build Agents and Skills", "agora"],
    ["Customer research", "workspace"],
  ]);
  expect(await getSkill(deps, owner.auth, AGORA_HELP.id)).toEqual({ ok: true, value: AGORA_HELP });
  expect(await getSkill(deps, other.auth, AGORA_HELP.id)).toEqual({ ok: true, value: AGORA_HELP });
  expect(AGORA_HELP).toMatchObject({
    name: "Agora help",
    description: "How to use Agora, answered from its usage guide.",
    version: 1,
    editedAt: new Date("2026-11-01T00:00:00.000Z"),
    origin: "agora",
    archived: false,
    tools: [],
    usedBy: [],
  });
  expect(AGORA_HELP.instructions).toContain("read_agora_help");
});

// fails if: someone who does not manage the Skills learns that "Agora help" exists
it("with Owners only, a member reads no Skill, Agora help included", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await setCreationRule(deps, owner.auth, "skillCreation", "owners");
  const member = await personIn(deps, owner.auth.workspaceId, max, "member");

  expect(await getSkill(deps, member.auth, AGORA_HELP.id)).toEqual(notFound);
  expect(await listSkills(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: an Owner edits, archives or restores a Skill of origin Agora
it("an Owner neither edits, archives nor restores Agora help", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const fields = { ...AGORA_HELP, toolIds: [] };

  expect(await editSkill(deps, owner.auth, AGORA_HELP.id, fields)).toEqual(notFound);
  expect(await archiveSkill(deps, owner.auth, AGORA_HELP.id)).toEqual(notFound);
  expect(await restoreSkill(deps, owner.auth, AGORA_HELP.id)).toEqual(notFound);
  expect(await getSkill(deps, owner.auth, AGORA_HELP.id)).toEqual({ ok: true, value: AGORA_HELP });
});

// fails if: "Agora help" is offered to an agent of the workspace, or an agent may be given it
it("Agora help is no choice of an agent, and an agent is refused it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const choices = await listAgentSkillChoices(deps, owner.auth);
  const created = await createAgent(deps, owner.auth, { ...ATLAS, skillIds: [AGORA_HELP.id] });

  expect(choices).toEqual({ ok: true, value: [] });
  expect(created).toEqual(notFound);
});

it("the built-in creation Skill is readable, immutable and explicit about validation", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const read = await getSkill(deps, owner.auth, "00000000-0000-4000-8000-00000000a902");
  expect(read).toEqual({ ok: true, value: BUILD_AGENTS_AND_SKILLS });
  expect(BUILD_AGENTS_AND_SKILLS).toMatchObject({
    id: "00000000-0000-4000-8000-00000000a902",
    name: "Build Agents and Skills",
    version: 1,
    archived: false,
    editedAt: new Date("2026-11-05T00:00:00.000Z"),
    origin: "agora",
    tools: [],
    usedBy: [],
  });
  expect(BUILD_AGENTS_AND_SKILLS.description).toContain("validate");
  expect(BUILD_AGENTS_AND_SKILLS.whenToUse).toContain("create a Skill");
  // #932: the visible card and its run tool are released with these instructions.
  expect(BUILD_AGENTS_AND_SKILLS.instructions).toContain("call the propose_skill tool");
  expect(BUILD_AGENTS_AND_SKILLS.instructions).toContain("Create, Edit and Decline");
  expect(BUILD_AGENTS_AND_SKILLS.instructions).toContain("sees your proposal on a card");
  expect(BUILD_AGENTS_AND_SKILLS.instructions).toContain("You never create anything");
  expect(BUILD_AGENTS_AND_SKILLS.instructions).toContain("grants no access to knowledge");
});
