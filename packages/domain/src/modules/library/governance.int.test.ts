import { readFileSync } from "node:fs";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { ownerOfNewWorkspace, type Person, personIn } from "../../testing/people.ts";
import { createAgent, listAgents } from "../agents/index.ts";
import { invitePerson, listMembers, setAgentPermission } from "../identity/index.ts";
import { createSkill } from "./create-skill.ts";
import { editSkill } from "./edit-skill.ts";
import { getGovernance, setGovernance } from "./governance.ts";
import { addGroupMember, createGroup, removeGroup, removeGroupMember } from "./groups.ts";
import { listSkills } from "./list-skills.ts";
import { listSkillMetisTools } from "./metis-choices.ts";
import type { SkillFields } from "./skills.repo.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const ann = { subject: "google-ann", email: "ann@globex.test", name: "Ann" };

const agentFields = (name: string) => ({ name, description: "", instructions: "Be brief.", model: "test-small" });
const skillFields = (name: string): SkillFields => ({
  name,
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  toolIds: [],
});
const outcome = (result: { ok: true } | { ok: false; error: { code: string } }) =>
  result.ok ? "ok" : result.error.code;

const everyone = { rule: "everyone", groups: [] };
const unchanged = { rule: "everyone" as const, groupIds: [] };
const audits = (deps: TestDeps) => deps.logger.lines.filter((line) => line.msg === "audit");

async function groupNamed(deps: TestDeps, owner: Person, name: string): Promise<string> {
  const group = await createGroup(deps, owner.auth, { name });
  if (!group.ok) throw new Error(group.error.code);
  return group.value.id;
}

/**
 * Ada is the Owner of Acme; Grace is a member in the group Builders; Bea a member out of it; Max a Manager out of it.
 * Both options are on Builders.
 */
async function acmeWithBuilders(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const inGroup = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outOfGroup = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const manager = await personIn(deps, owner.auth.workspaceId, max, "manager");
  const builders = await groupNamed(deps, owner, "Builders");
  const added = await addGroupMember(deps, owner.auth, { groupId: builders, userId: inGroup.auth.userId });
  if (!added.ok) throw new Error(added.error.code);
  const set = await setGovernance(deps, owner.auth, {
    agentCreation: { rule: "groups", groupIds: [builders] },
    skillCreation: { rule: "groups", groupIds: [builders] },
  });
  if (!set.ok) throw new Error(set.error.code);
  return { owner, inGroup, outOfGroup, manager, builders };
}

// fails if: a new workspace does not start with Everyone for both, or one Owner's choice reaches another workspace
it("a new workspace starts with Everyone, and an Owner's change stays in their workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  expect(await getGovernance(deps, acme.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });

  const changed = await setGovernance(deps, acme.auth, {
    agentCreation: { rule: "owners", groupIds: [] },
    skillCreation: unchanged,
  });

  const ownersOnly = { agentCreation: { rule: "owners", groups: [] }, skillCreation: everyone };
  expect(changed).toEqual({ ok: true, value: ownersOnly });
  expect(await getGovernance(deps, acme.auth)).toEqual({ ok: true, value: ownersOnly });
  expect(await getGovernance(deps, globex.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });
  expect(audits(deps)).toEqual([
    expect.objectContaining({
      action: "workspace.agent_creation_changed",
      actorId: toPublicId("user", acme.auth.userId),
      subjectId: toPublicId("workspace", acme.auth.workspaceId),
      to: "owners",
      groups: "",
    }),
  ]);
});

// fails if: the chosen groups are not kept, shown by name, or written in the Activity log by their public ids
it("an Owner chooses groups for each option, and the Activity log names them", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const builders = await groupNamed(deps, owner, "Builders");
  const analysts = await groupNamed(deps, owner, "Analysts");

  const changed = await setGovernance(deps, owner.auth, {
    agentCreation: { rule: "groups", groupIds: [builders, analysts, builders] },
    skillCreation: { rule: "groups", groupIds: [analysts] },
  });

  const expected = {
    agentCreation: {
      rule: "groups",
      groups: [
        { id: analysts, name: "Analysts" },
        { id: builders, name: "Builders" },
      ],
    },
    skillCreation: { rule: "groups", groups: [{ id: analysts, name: "Analysts" }] },
  };
  expect(changed).toEqual({ ok: true, value: expected });
  expect(await getGovernance(deps, owner.auth)).toEqual({ ok: true, value: expected });
  expect(audits(deps).map((line) => [line.action, line.to, line.groups])).toEqual([
    ["workspace.agent_creation_changed", "groups", `${toPublicId("group", analysts)},${toPublicId("group", builders)}`],
    ["workspace.skill_creation_changed", "groups", toPublicId("group", analysts)],
  ]);

  const narrowed = await setGovernance(deps, owner.auth, {
    agentCreation: { rule: "groups", groupIds: [builders] },
    skillCreation: { rule: "groups", groupIds: [analysts] },
  });
  expect(narrowed.ok && narrowed.value.agentCreation.groups).toEqual([{ id: builders, name: "Builders" }]);
  expect(audits(deps).map((line) => line.action)).toEqual([
    "workspace.agent_creation_changed",
    "workspace.skill_creation_changed",
    "workspace.agent_creation_changed",
  ]);

  const back = await setGovernance(deps, owner.auth, { agentCreation: unchanged, skillCreation: unchanged });
  expect(back).toEqual({ ok: true, value: { agentCreation: everyone, skillCreation: everyone } });
});

// fails if: an Owner names a group of another workspace, or one removed, and it is kept
it("a group of another workspace, or a removed one, is refused and nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, linus, "Globex");
  const foreign = await groupNamed(deps, other, "Builders");
  const removed = await groupNamed(deps, owner, "Old");
  const gone = await removeGroup(deps, owner.auth, removed);
  if (!gone.ok) throw new Error(gone.error.code);

  for (const groupId of [foreign, removed]) {
    expect(
      await setGovernance(deps, owner.auth, {
        agentCreation: { rule: "owners", groupIds: [] },
        skillCreation: { rule: "groups", groupIds: [groupId] },
      }),
    ).toEqual({ ok: false, error: { code: "group_not_found" } });
  }
  expect(await getGovernance(deps, owner.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });
  expect(audits(deps)).toEqual([]);
});

// fails if: groups an Owner named are kept while the option is not on groups
it("groups named with another rule are not kept", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const builders = await groupNamed(deps, owner, "Builders");

  const changed = await setGovernance(deps, owner.auth, {
    agentCreation: { rule: "owners", groupIds: [builders] },
    skillCreation: unchanged,
  });

  expect(changed).toEqual({
    ok: true,
    value: { agentCreation: { rule: "owners", groups: [] }, skillCreation: everyone },
  });
});

// fails if: a member or a Manager reads or changes Governance, or a refused change still lands
it("a member or a Manager neither reads nor changes Governance", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const manager = await personIn(deps, owner.auth.workspaceId, max, "manager");
  const change = { agentCreation: { rule: "owners" as const, groupIds: [] }, skillCreation: unchanged };

  for (const person of [member, manager]) {
    expect(await getGovernance(deps, person.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
    expect(await setGovernance(deps, person.auth, change)).toEqual({ ok: false, error: { code: "forbidden" } });
  }
  expect(await getGovernance(deps, owner.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });
  expect(audits(deps)).toEqual([]);
});

// fails if: a session pointing at a workspace that does not exist reads a Governance
it("an Owner's session for a workspace that does not exist reads no Governance", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const gone = { ...owner.auth, workspaceId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3ff" };

  expect(await getGovernance(deps, gone)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: under Everyone, People shows only who an Owner allowed instead of everyone, or loses the per-person
// permission it shows apart (#1115)
it("with Everyone, Members shows every person creating agents, and who an Owner allowed apart", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.auth.workspaceId, grace, "member");

  const members = await listMembers(deps, owner.auth);

  const shown = members.ok
    ? members.value.members.map((member) => [member.name, member.canCreateAgents, member.allowedToCreateAgents])
    : [];
  expect(shown).toEqual([
    ["Ada", true, false],
    ["Grace", true, false],
  ]);
});

// fails if: the audit names a person, an invite or the workspace by another kind of public id
it("the audit names each subject by its own kind of public id", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  const invited = await invitePerson(deps, owner.auth, { email: "linus@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  await setCreationRule(deps, owner.auth, "agentCreation", "owners");

  expect(audits(deps).map((line) => line.subjectId)).toEqual([
    toPublicId("user", member.auth.userId),
    toPublicId("invite", invited.value.invite.id),
    toPublicId("workspace", owner.auth.workspaceId),
  ]);
});

// fails if: an Owner demoted after signing in still changes Governance with the role of their session
it("an Owner demoted since the session started is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const demoted = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const result = await setGovernance(
    deps,
    { ...demoted.auth, role: "owner" },
    { agentCreation: { rule: "owners", groupIds: [] }, skillCreation: unchanged },
  );

  expect(result).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await getGovernance(deps, owner.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });
});

// fails if: with groups, a person out of them creates agents, or one in them is refused (#996)
it("with groups, only the Owners and the people of the chosen groups create agents", async () => {
  const deps = makeTestDeps();
  const { owner, inGroup, outOfGroup, manager } = await acmeWithBuilders(deps);

  expect({
    owner: outcome(await createAgent(deps, owner.auth, agentFields("Atlas"))),
    inGroup: outcome(await createAgent(deps, inGroup.auth, agentFields("Hermes"))),
    outOfGroup: outcome(await createAgent(deps, outOfGroup.auth, agentFields("Iris"))),
    manager: outcome(await createAgent(deps, manager.auth, agentFields("Juno"))),
  }).toEqual({ owner: "ok", inGroup: "ok", outOfGroup: "forbidden", manager: "forbidden" });
  const canCreate = async (person: Person) => (await listAgents(deps, person.auth)).canCreate;
  expect([
    await canCreate(owner),
    await canCreate(inGroup),
    await canCreate(outOfGroup),
    await canCreate(manager),
  ]).toEqual([true, true, false, false]);
});

// fails if: with groups, a person out of them creates Skills or reads Library → Skills, or one in them is refused
it("with groups, only the Owners and the people of the chosen groups create Skills", async () => {
  const deps = makeTestDeps();
  const { owner, inGroup, outOfGroup, manager } = await acmeWithBuilders(deps);

  expect({
    owner: outcome(await createSkill(deps, owner.auth, skillFields("Research"))),
    inGroup: outcome(await createSkill(deps, inGroup.auth, skillFields("Interviews"))),
    outOfGroup: outcome(await createSkill(deps, outOfGroup.auth, skillFields("Notes"))),
    manager: outcome(await createSkill(deps, manager.auth, skillFields("Plans"))),
  }).toEqual({ owner: "ok", inGroup: "ok", outOfGroup: "forbidden", manager: "forbidden" });
  expect(outcome(await listSkills(deps, outOfGroup.auth))).toBe("forbidden");
  expect(await listSkillMetisTools(deps, outOfGroup.auth)).toBeNull();
  expect(await listSkillMetisTools(deps, inGroup.auth)).toEqual([]);
});

// fails if: a member who creates Skills sees or edits a Skill someone else created
it("a member who creates Skills manages only their own", async () => {
  const deps = makeTestDeps();
  const { owner, inGroup } = await acmeWithBuilders(deps);
  const ownersSkill = await createSkill(deps, owner.auth, skillFields("Research"));
  const ownSkill = await createSkill(deps, inGroup.auth, skillFields("Interviews"));
  if (!ownersSkill.ok || !ownSkill.ok) throw new Error("the Skills were not created");

  const names = async (person: Person) => {
    const list = await listSkills(deps, person.auth);
    return list.ok ? list.value.filter((skill) => skill.origin === "workspace").map((skill) => skill.name) : [];
  };
  expect(await names(inGroup)).toEqual(["Interviews"]);
  expect(await names(owner)).toEqual(["Interviews", "Research"]);
  expect(outcome(await editSkill(deps, inGroup.auth, ownersSkill.value.id, skillFields("Mine")))).toBe(
    "skill_not_found",
  );
  expect(outcome(await editSkill(deps, inGroup.auth, ownSkill.value.id, skillFields("Interviews 2")))).toBe("ok");
});

// fails if: leaving a chosen group, or the group's removal, leaves the person creating agents and Skills
it("leaving the group, or its removal, takes the permission at once", async () => {
  const deps = makeTestDeps();
  const { owner, inGroup, outOfGroup, builders } = await acmeWithBuilders(deps);
  const ownSkill = await createSkill(deps, inGroup.auth, skillFields("Interviews"));
  if (!ownSkill.ok) throw new Error(ownSkill.error.code);
  const second = await groupNamed(deps, owner, "Second");
  await addGroupMember(deps, owner.auth, { groupId: second, userId: outOfGroup.auth.userId });
  await setCreationRule(deps, owner.auth, "agentCreation", "groups", [builders, second]);

  const left = await removeGroupMember(deps, owner.auth, { groupId: builders, userId: inGroup.auth.userId });
  if (!left.ok) throw new Error(left.error.code);
  expect(outcome(await createAgent(deps, inGroup.auth, agentFields("Atlas")))).toBe("forbidden");
  expect(outcome(await createSkill(deps, inGroup.auth, skillFields("Notes")))).toBe("forbidden");
  expect(outcome(await editSkill(deps, inGroup.auth, ownSkill.value.id, skillFields("Interviews 2")))).toBe(
    "skill_not_found",
  );

  expect(outcome(await createAgent(deps, outOfGroup.auth, agentFields("Hermes")))).toBe("ok");
  const removed = await removeGroup(deps, owner.auth, second);
  if (!removed.ok) throw new Error(removed.error.code);
  expect(outcome(await createAgent(deps, outOfGroup.auth, agentFields("Iris")))).toBe("forbidden");
  const governance = await getGovernance(deps, owner.auth);
  expect(governance.ok && governance.value.agentCreation.groups).toEqual([{ id: builders, name: "Builders" }]);
});

// fails if: removing the only chosen group leaves an option on Groups with none, which the screen cannot save past
it("removing the only chosen group puts the option on Owners only, and the other option still saves", async () => {
  const deps = makeTestDeps();
  const { owner, inGroup, builders } = await acmeWithBuilders(deps);
  const before = audits(deps).length;

  const removed = await removeGroup(deps, owner.auth, builders);
  if (!removed.ok) throw new Error(removed.error.code);

  const ownersOnly = { rule: "owners", groups: [] };
  expect(await getGovernance(deps, owner.auth)).toEqual({
    ok: true,
    value: { agentCreation: ownersOnly, skillCreation: ownersOnly },
  });
  expect(
    audits(deps)
      .slice(before)
      .map((line) => [line.action, line.to, line.groups]),
  ).toEqual([
    ["workspace.agent_creation_changed", "owners", ""],
    ["workspace.skill_creation_changed", "owners", ""],
  ]);
  expect(outcome(await createAgent(deps, inGroup.auth, agentFields("Atlas")))).toBe("forbidden");
  expect(await setGovernance(deps, owner.auth, { skillCreation: unchanged })).toEqual({
    ok: true,
    value: { agentCreation: ownersOnly, skillCreation: everyone },
  });
});

// fails if: removing one of two chosen groups takes the option off Groups, or writes a change that did not happen
it("removing one of two chosen groups keeps the option on Groups", async () => {
  const deps = makeTestDeps();
  const { owner, builders } = await acmeWithBuilders(deps);
  const second = await groupNamed(deps, owner, "Second");
  await setCreationRule(deps, owner.auth, "agentCreation", "groups", [builders, second]);
  const before = audits(deps).length;

  const removed = await removeGroup(deps, owner.auth, second);
  if (!removed.ok) throw new Error(removed.error.code);

  const governance = await getGovernance(deps, owner.auth);
  expect(governance.ok && governance.value.agentCreation).toEqual({
    rule: "groups",
    groups: [{ id: builders, name: "Builders" }],
  });
  expect(audits(deps).slice(before)).toEqual([]);
});

// fails if: a group chosen in one workspace gives the permission in another
it("a group chosen in one workspace gives nothing in another", async () => {
  const deps = makeTestDeps();
  await acmeWithBuilders(deps);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const globexMember = await personIn(deps, globex.auth.workspaceId, ann, "member");
  const globexGroup = await groupNamed(deps, globex, "Builders");
  await setCreationRule(deps, globex.auth, "agentCreation", "groups", [globexGroup]);

  expect(outcome(await createAgent(deps, globexMember.auth, agentFields("Atlas")))).toBe("forbidden");
});

// fails if: a member allowed person by person loses agents when the option is on groups
it("with groups, a member an Owner allowed still creates agents", async () => {
  const deps = makeTestDeps();
  const { owner, outOfGroup } = await acmeWithBuilders(deps);
  await setAgentPermission(deps, owner.auth, { userId: outOfGroup.auth.userId, allowed: true });

  expect(outcome(await createAgent(deps, outOfGroup.auth, agentFields("Atlas")))).toBe("ok");
  expect(outcome(await createSkill(deps, outOfGroup.auth, skillFields("Notes")))).toBe("forbidden");
});

const migrationFile = (name: string) => readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8");

// fails if: a migration gives the workspaces that existed Everyone instead of keeping Owners only
it("the migrations keep Owners only in the workspaces that existed before them", async () => {
  const deps = makeTestDeps();
  const existing = await ownerOfNewWorkspace(deps, ada);
  const skillStatements = migrationFile("0065_governance_groups.sql")
    .split("--> statement-breakpoint")
    .filter((statement) => statement.includes('"skill_creation"'))
    .join("");
  // One query, one transaction: the columns come back even when a migration fails. 0057 writes the check of its
  // time, with two values; the one of 0062 is put back after it, as the next tests of this worker need it.
  await deps.db.$client.query(
    `alter table "workspace" drop constraint "workspace_agent_creation_check";
     alter table "workspace" drop constraint "workspace_skill_creation_check";
     alter table "workspace" drop column "agent_creation";
     alter table "workspace" drop column "skill_creation";
     ${migrationFile("0057_workspace_agent_creation.sql")};
     alter table "workspace" drop constraint "workspace_agent_creation_check";
     alter table "workspace" add constraint "workspace_agent_creation_check"
       check ("workspace"."agent_creation" in ('everyone', 'owners', 'groups'));
     ${skillStatements}`,
  );
  const created = await ownerOfNewWorkspace(deps, linus, "Globex");

  expect(await getGovernance(deps, existing.auth)).toEqual({
    ok: true,
    value: { agentCreation: { rule: "owners", groups: [] }, skillCreation: { rule: "owners", groups: [] } },
  });
  expect(await getGovernance(deps, created.auth)).toEqual({
    ok: true,
    value: { agentCreation: everyone, skillCreation: everyone },
  });
});
