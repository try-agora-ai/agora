import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { giveSkillOldCollections } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "./agora-skills.ts";
import { archiveSkill } from "./archive-skill.ts";
import { createCollection } from "./create-collection.ts";
import { createSkill } from "./create-skill.ts";
import { createTool } from "./create-tool.ts";
import { editSkill } from "./edit-skill.ts";
import { getSkill } from "./get-skill.ts";
import { skillVersion, skillVersionCollection } from "./library.schema.ts";
import { listSkills } from "./list-skills.ts";
import { restoreSkill } from "./restore-skill.ts";
import type { SkillFields } from "./skills.repo.ts";

// #644: an Owner creates, edits (a new version) and archives a Skill of the workspace, in Library → Skills.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

const research: SkillFields = {
  name: "Customer research",
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  toolIds: [],
};

// fails if: a Skill is not saved with its version 1, or the list does not show it
it("an Owner creates a Skill and the list shows it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const created = await createSkill(deps, owner.auth, research);

  expect(
    created.ok && { name: created.value.name, version: created.value.version, archived: created.value.archived },
  ).toEqual({ name: "Customer research", version: 1, archived: false });
  const listed = await listSkills(deps, owner.auth);
  // #766: the Skills of origin Agora come first, in every workspace.
  expect(listed.ok && listed.value.map((skill) => skill.name)).toEqual([
    "Agora help",
    "Build Agents and Skills",
    "Customer research",
  ]);
});

// fails if: a Skill saved with Collections before ADR-0082 still shows them, its next version is written with them,
// or the old version's rows are touched (ADR-0024)
it("saving a Skill that had Collections writes the new version without them, and the old rows stay", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const dataSourceId = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Notes", kind: "notion" });
  const collection = await createCollection(deps, owner.auth, { name: "Interviews", items: [{ dataSourceId }] });
  if (!collection.ok) throw new Error(collection.error.code);
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);
  await giveSkillOldCollections(deps, owner.auth, created.value.id, [collection.value.id]);

  const read = await getSkill(deps, owner.auth, created.value.id);
  const edited = await editSkill(deps, owner.auth, created.value.id, {
    ...research,
    instructions: "Quote, then group.",
  });

  expect(read.ok && Object.keys(read.value)).not.toContain("collections");
  expect(edited.ok && edited.value.version).toBe(2);
  const rows = await deps.db
    .select({ number: skillVersion.number })
    .from(skillVersionCollection)
    .innerJoin(skillVersion, eq(skillVersion.id, skillVersionCollection.skillVersionId));
  expect(rows).toEqual([{ number: 1 }]);
});

// fails if: the list gives a Skill the Tools of another
it("the list gives each Skill its own Tools", async () => {
  const toolServer = new FakeToolServer();
  toolServer.serve("https://mcp.linear.test/mcp", "lin_api_token", [
    { name: "list_issues", description: "List issues", inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  const deps = makeTestDeps({ toolServer });
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createTool(deps, owner.auth, {
    name: "Linear",
    serverUrl: "https://mcp.linear.test/mcp",
    token: "lin_api_token",
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!tool.ok) throw new Error(tool.error.code);
  await createSkill(deps, owner.auth, { ...research, name: "With Linear", toolIds: [tool.value.id] });
  await createSkill(deps, owner.auth, { ...research, name: "Without tools" });

  const listed = await listSkills(deps, owner.auth);

  expect(listed.ok && listed.value.map((each) => [each.name, each.tools.map((t) => t.name)])).toEqual([
    ["Agora help", []],
    ["Build Agents and Skills", []],
    ["With Linear", ["Linear"]],
    ["Without tools", []],
  ]);
});

// fails if: an edit overwrites the version, saving without a change writes one, or the name stays the old one
it("an edit writes version 2 with the new name, and the same fields again write nothing", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);

  const edited = await editSkill(deps, owner.auth, created.value.id, { ...research, name: "Interview notes" });
  const again = await editSkill(deps, owner.auth, created.value.id, { ...research, name: "Interview notes" });

  expect(edited.ok && [edited.value.name, edited.value.version]).toEqual(["Interview notes", 2]);
  expect(again.ok && again.value.version).toBe(2);
});

// fails if: two active Skills share a name in other capitals
it("a second Skill with the same name in other capitals is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await createSkill(deps, owner.auth, research);

  const second = await createSkill(deps, owner.auth, { ...research, name: "customer RESEARCH" });

  expect(second).toEqual({ ok: false, error: { code: "skill_name_taken" } });
});

// fails if: archiving does not mark the Skill, an archived one can be edited, or restoring does not bring it back
it("an Owner archives a Skill, which cannot be edited until restored", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);

  const archived = await archiveSkill(deps, owner.auth, created.value.id);
  const edit = await editSkill(deps, owner.auth, created.value.id, { ...research, instructions: "Other" });
  const restored = await restoreSkill(deps, owner.auth, created.value.id);

  expect(archived.ok && archived.value.archived).toBe(true);
  expect(edit).toEqual({ ok: false, error: { code: "skill_archived" } });
  expect(restored.ok && restored.value.archived).toBe(false);
});

// fails if: with Owners only (#996), a member creates, reads, edits or archives a Skill, or learns that one exists
it("with Owners only, a member of the workspace is answered as for no Skill", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await setCreationRule(deps, owner.auth, "skillCreation", "owners");
  const member = await personIn(deps, owner.auth.workspaceId, max, "member");
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);
  const skillId = created.value.id;

  expect(await createSkill(deps, member.auth, { ...research, name: "Other" })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await listSkills(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  const notFound = { ok: false, error: { code: "skill_not_found" } };
  expect(await getSkill(deps, member.auth, skillId)).toEqual(notFound);
  expect(await editSkill(deps, member.auth, skillId, { ...research, instructions: "Other" })).toEqual(notFound);
  expect(await archiveSkill(deps, member.auth, skillId)).toEqual(notFound);
});

// fails if: a workspace reads, edits or archives another's Skill
it("the Owner of another workspace does not see the Skill nor give it a Collection of theirs", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, bob, "Globex");
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);

  const notFound = { ok: false, error: { code: "skill_not_found" } };
  expect(await getSkill(deps, other.auth, created.value.id)).toEqual(notFound);
  expect(await editSkill(deps, other.auth, created.value.id, research)).toEqual(notFound);
  expect(await archiveSkill(deps, other.auth, created.value.id)).toEqual(notFound);
  // #766: only the Skills of origin Agora, which every workspace has.
  expect(await listSkills(deps, other.auth)).toEqual({ ok: true, value: [AGORA_HELP, BUILD_AGENTS_AND_SKILLS] });
});

// fails if: "Used by" leaves out the agent that uses the Skill
it("a Skill shows the agents that use it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const created = await createSkill(deps, owner.auth, research);
  if (!created.ok) throw new Error(created.error.code);
  const agent = await createAgent(deps, owner.auth, { ...ATLAS, skillIds: [created.value.id] });
  if (!agent.ok) throw new Error(agent.error.code);

  const read = await getSkill(deps, owner.auth, created.value.id);

  expect(read.ok && read.value.usedBy).toEqual([{ id: agent.value.id, name: "Atlas", archived: false }]);
});
