import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { type Person, personIn } from "../../testing/people.ts";
import {
  archiveAgent,
  createAgent,
  editAgent,
  getAgent,
  listAgents,
  restoreAgent,
  saveModelSettings,
} from "../agents/index.ts";
import { createCollection, entryAccess, listCollections, listRoomCollections } from "../library/index.ts";
import {
  addRoomMember,
  archiveRoom,
  findActiveTeamRoom,
  findDefaultRoomId,
  getRoom,
  listRooms,
  removeRoomAgent,
  renameRoom,
  restoreRoom,
} from "../rooms/index.ts";
import { createTeamFromTemplate, listTeamTemplates } from "./create-team.ts";
import { answerCompanyStep, createWorkspaceWithOnboarding, getOnboarding } from "./onboarding.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;
type Auth = Person["auth"];

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The catalog of a workspace with an OpenAI key: GPT-6 Luna among others, GPT-5 too. */
const withLuna = () =>
  makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "gpt-5", name: "GPT-5", provider: "openai" },
        { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
        { id: "gpt-6-sol", name: "GPT-6 Sol", provider: "openai" },
      ]),
    ],
  });

/** A person creates their workspace from the web, which starts its first-run setup. */
async function ownerOf(deps: TestDeps, account: typeof ada, name = "Acme"): Promise<Auth> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

async function apply(deps: TestDeps, auth: Auth, templateId: string) {
  const created = await createTeamFromTemplate(deps, auth, { templateId });
  if (!created.ok) throw new Error(created.error.code);
  return created.value;
}

async function roomOf(deps: TestDeps, auth: Auth, roomId: string | null) {
  const room = await getRoom(deps, auth, roomId ?? "");
  if (!room.ok) throw new Error(room.error.code);
  return room.value;
}

async function roomCollectionNames(deps: TestDeps, auth: Auth, roomId: string) {
  const collections = await listRoomCollections(deps, auth, roomId);
  if (!collections.ok) throw new Error(collections.error.code);
  return [...new Set(collections.value.map((collection) => collection.name))].sort();
}

const namesOf = (agents: Array<{ name: string }>) => agents.map((agent) => agent.name).sort();

// fails if: a template puts its agents in General, or its Room lacks the person as admin, the agents or the Company
it("one click writes the Product team on GPT-6 Luna, in a Product Room led by PM, reading the Company", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  const team = await apply(deps, owner, "product");

  expect(namesOf(team.agents)).toEqual(["PM", "Researcher", "Writer"]);
  const room = await roomOf(deps, owner, team.roomId);
  expect(room.name).toBe("Product");
  expect(room.members.map((member) => [member.name, member.role])).toEqual([["Ada", "admin"]]);
  expect(namesOf(room.agents)).toEqual(["PM", "Researcher", "Writer"]);
  expect(await roomCollectionNames(deps, owner, room.id)).toEqual(["Company"]);
  const pm = team.agents.find((agent) => agent.name === "PM");
  expect(await findActiveTeamRoom(deps.db, owner, "product")).toEqual({ id: room.id, leadAgentId: pm?.id });
  const general = await roomOf(deps, owner, (await findDefaultRoomId(deps.db, owner)) ?? null);
  expect(general.agents).toEqual([]);
  const agents = (await listAgents(deps, owner)).agents;
  expect(agents.map((agent) => [agent.name, agent.model.id, agent.version]).sort()).toEqual([
    ["PM", "gpt-6-luna", 1],
    ["Researcher", "gpt-6-luna", 1],
    ["Writer", "gpt-6-luna", 1],
  ]);
  expect(team.firstTasks.map((task) => task.agent.name)).toEqual(["PM", "Researcher", "Writer"]);
});

// fails if: a template's Room takes another template's agents, a second Collection, or a name other than its area's
it("each of the six templates writes its own Room with its agents and the Company, and nothing else", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  const teams = [];
  for (const id of ["support", "sales", "marketing", "operations", "product", "engineering"]) {
    teams.push(await apply(deps, owner, id));
  }

  const rooms = [];
  for (const team of teams) {
    const room = await roomOf(deps, owner, team.roomId);
    rooms.push([room.name, namesOf(room.agents), await roomCollectionNames(deps, owner, room.id)]);
  }
  expect(rooms).toEqual([
    ["Support", ["Guide", "Triage"], ["Company"]],
    ["Sales", ["Closer", "Outreach", "Scout"], ["Company"]],
    ["Marketing", ["Copywriter", "Social", "Strategist"], ["Company"]],
    ["Operations", ["Analyst", "Planner"], ["Company"]],
    ["Product", ["PM", "Researcher", "Writer"], ["Company"]],
    ["Engineering", ["Responder", "Reviewer"], ["Company"]],
  ]);
  const models = new Set((await listAgents(deps, owner)).agents.map((agent) => agent.model.id));
  expect([...models]).toEqual(["gpt-6-luna"]);
});

// fails if: an Owner's GPT-5 default reaches a template agent, another default is ignored, or no model falls back
it("passes over a GPT-5 default for GPT-6 Luna, keeps another default, and refuses with no model", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const choose = (defaultModelId: string) =>
    saveModelSettings(deps, owner, { disabledProviders: [], disabledModels: [], defaultModelId });

  expect((await choose("gpt-5")).ok).toBe(true);
  const support = await apply(deps, owner, "support");
  const triage = await getAgent(deps, owner, support.agents[0]?.id ?? "");
  expect(triage.ok && triage.value.model.id).toBe("gpt-6-luna");

  expect((await choose("gpt-6-sol")).ok).toBe(true);
  const engineering = await apply(deps, owner, "engineering");
  const reviewer = await getAgent(deps, owner, engineering.agents[0]?.id ?? "");
  expect(reviewer.ok && reviewer.value.model.id).toBe("gpt-6-sol");

  const plain = makeTestDeps();
  const other = await ownerOf(plain, linus, "Globex");
  expect(await createTeamFromTemplate(plain, other, { templateId: "support" })).toEqual({
    ok: false,
    error: { code: "model_not_supported" },
  });
  expect((await listAgents(plain, other)).agents).toEqual([]);
  expect((await listRooms(plain, other)).map((room) => room.name)).toEqual(["General"]);
});

// fails if: the company's description does not reach the agents' instructions
it("puts what the company does in the instructions of each agent", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  await answerCompanyStep(deps, owner, { description: "We sell solar panels to farms." });

  const team = await apply(deps, owner, "engineering");

  const reviewer = await getAgent(deps, owner, team.agents[0]?.id ?? "");
  if (!reviewer.ok) throw new Error(reviewer.error.code);
  expect(reviewer.value.instructions).toContain("About the company you work for: We sell solar panels to farms.");
});

// fails if: two clicks at once write two Rooms or two teams, or a renamed Room or agent is not found again
it("applying the same template at once, and again after renaming its Room and an agent, keeps one team", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  const [first, second] = await Promise.all([apply(deps, owner, "support"), apply(deps, owner, "support")]);

  expect(second.roomId).toBe(first.roomId);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "Triage"]);
  const guide = first.agents.find((agent) => agent.name === "Guide");
  const renamed = await renameRoom(deps, owner, { roomId: first.roomId ?? "", eventId: randomUUID(), name: "Help" });
  expect(renamed.ok).toBe(true);
  const current = await getAgent(deps, owner, guide?.id ?? "");
  if (!current.ok) throw new Error(current.error.code);
  const edited = await editAgent(deps, owner, current.value.id, {
    name: "Helper",
    description: current.value.description,
    instructions: current.value.instructions,
    model: current.value.model.id,
  });
  expect(edited.ok).toBe(true);

  const third = await apply(deps, owner, "support");

  expect(third.roomId).toBe(first.roomId);
  expect(namesOf(third.agents)).toEqual(["Helper", "Triage"]);
  expect(third.firstTasks.map((task) => task.agent.name)).toEqual(["Helper", "Triage", "Helper"]);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Helper", "Triage"]);
  expect((await listRooms(deps, owner)).map((room) => room.name).sort()).toEqual(["General", "Help"]);
});

// fails if: an agent of the workspace that only shares a name is taken for the team's agent
it("a namesake agent is left alone: the team's agent gets the next free name", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const namesake = await createAgent(deps, owner, {
    name: "Guide",
    description: "Tour guide",
    instructions: "Show people around.",
    model: "gpt-6-sol",
  });
  if (!namesake.ok) throw new Error(namesake.error.code);

  const team = await apply(deps, owner, "support");

  expect(namesOf(team.agents)).toEqual(["Guide2", "Triage"]);
  expect(team.agents.map((agent) => agent.id)).not.toContain(namesake.value.id);
  const room = await roomOf(deps, owner, team.roomId);
  expect(namesOf(room.agents)).toEqual(["Guide2", "Triage"]);
  expect(team.firstTasks.map((task) => task.agent.name)).toEqual(["Guide2", "Triage", "Guide2"]);
  const again = await apply(deps, owner, "support");
  expect(namesOf(again.agents)).toEqual(["Guide2", "Triage"]);
});

// fails if: the lead stays on an agent that left, the next agent does not take over, or a Room left without agents
// does not take the first that comes back as its lead
it("when the lead leaves the team's Room, the next agent leads; with none left, the first back does", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const team = await apply(deps, owner, "product");
  const roomId = team.roomId ?? "";
  const [pm, researcher, writer] = team.agents;
  const remove = (agentId: string) => removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });

  expect((await remove(pm?.id ?? "")).ok).toBe(true);
  expect((await findActiveTeamRoom(deps.db, owner, "product"))?.leadAgentId).toBe(researcher?.id);
  expect((await remove(writer?.id ?? "")).ok).toBe(true);
  expect((await findActiveTeamRoom(deps.db, owner, "product"))?.leadAgentId).toBe(researcher?.id);
  expect((await remove(researcher?.id ?? "")).ok).toBe(true);
  expect((await findActiveTeamRoom(deps.db, owner, "product"))?.leadAgentId).toBe(null);

  const again = await apply(deps, owner, "product");

  expect(again.roomId).toBe(roomId);
  expect(namesOf((await roomOf(deps, owner, roomId)).agents)).toEqual(["PM", "Researcher", "Writer"]);
  expect((await findActiveTeamRoom(deps.db, owner, "product"))?.leadAgentId).toBe(pm?.id);
});

// fails if: an archived team Room blocks a new one, or restoring it collides with the new one
it("archiving the team's Room frees the template, and the archived Room can still be restored", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const first = await apply(deps, owner, "sales");
  expect((await archiveRoom(deps, owner, { roomId: first.roomId ?? "", eventId: randomUUID() })).ok).toBe(true);

  const second = await apply(deps, owner, "sales");

  expect(second.roomId).not.toBe(first.roomId);
  expect(namesOf((await roomOf(deps, owner, second.roomId)).agents)).toEqual(["Closer", "Outreach", "Scout"]);
  expect((await restoreRoom(deps, owner, { roomId: first.roomId ?? "", eventId: randomUUID() })).ok).toBe(true);
  expect((await findActiveTeamRoom(deps.db, owner, "sales"))?.id).toBe(second.roomId);
  expect((await listRooms(deps, owner)).map((room) => room.name).sort()).toEqual(["General", "Sales", "Sales"]);
});

// fails if: Governance is bypassed by templates (#948)
it("a member who cannot create agents is refused and nothing is written", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  await setCreationRule(deps, owner, "agentCreation", "owners");
  const member = await personIn(deps, owner.workspaceId, bea, "member");

  const listed = await listTeamTemplates(deps, member.auth);
  const refused = await createTeamFromTemplate(deps, member.auth, { templateId: "product" });

  expect(listed.canCreate).toBe(false);
  expect(refused).toEqual({ ok: false, error: { code: "forbidden" } });
  expect((await listAgents(deps, owner)).agents).toEqual([]);
  expect((await listRooms(deps, owner)).map((room) => room.name)).toEqual(["General"]);
});

// fails if: a second person applying a template gets into, or writes a second, team Room someone else administers
it("a member who applies first administers the team's Room; an Owner applying later is not put in it", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");

  const byMember = await apply(deps, member.auth, "support");
  const byOwner = await apply(deps, owner, "support");

  const room = await roomOf(deps, member.auth, byMember.roomId);
  expect(room.members.map((one) => [one.name, one.role])).toEqual([["Bea", "admin"]]);
  expect(byOwner.roomId).toBe(null);
  expect(namesOf(byOwner.agents)).toEqual(["Guide", "Triage"]);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "Triage"]);
});

// fails if: a team or its Room reaches another workspace, or one workspace's team stops another's
it("each workspace gets its own team and Room, and neither sees the other's", async () => {
  const deps = withLuna();
  const acme = await ownerOf(deps, ada);
  const globex = await ownerOf(deps, linus, "Globex");

  const acmeTeam = await apply(deps, acme, "product");

  expect((await listAgents(deps, globex)).agents).toEqual([]);
  expect((await listRooms(deps, globex)).map((room) => room.name)).toEqual(["General"]);
  expect((await getRoom(deps, globex, acmeTeam.roomId ?? "")).ok).toBe(false);
  expect(await findActiveTeamRoom(deps.db, globex, "product")).toBe(undefined);
  const onboarding = await getOnboarding(deps, globex);
  expect(onboarding.ok && onboarding.value.step).toBe("company");

  const globexTeam = await apply(deps, globex, "product");

  expect(globexTeam.roomId).not.toBe(acmeTeam.roomId);
  expect(namesOf(globexTeam.agents)).toEqual(["PM", "Researcher", "Writer"]);
  const company = (await listCollections(deps, globex)).collections.find((one) => one.isCompany);
  const globexRoom = await listRoomCollections(deps, globex, globexTeam.roomId ?? "");
  expect(globexRoom.ok && [...new Set(globexRoom.value.map((one) => one.collectionId))]).toEqual([company?.id]);
});

// fails if: an unknown template writes anything, or "Start from scratch" writes agents or a Room
it("an unknown template is not found, and Start from scratch writes no agent nor Room", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  expect(await createTeamFromTemplate(deps, owner, { templateId: "legal" })).toEqual({
    ok: false,
    error: { code: "template_not_found" },
  });
  expect(await createTeamFromTemplate(deps, owner, { templateId: "scratch" })).toEqual({
    ok: true,
    value: { agents: [], roomId: null, firstTasks: [], endedTeamStep: "skipped" },
  });
  expect((await listAgents(deps, owner)).agents).toEqual([]);
  expect((await listRooms(deps, owner)).map((room) => room.name)).toEqual(["General"]);
});

/** A restricted Collection the Owner creates, which a member without a grant does not read. */
async function restrictedCollection(deps: TestDeps, owner: Auth) {
  const created = await createCollection(deps, owner, { name: "Payroll", audience: "restricted", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

/** The Owner gives an agent only the restricted Collection. */
async function restrictAgent(deps: TestDeps, owner: Auth, agentId: string, collectionId: string) {
  const current = await getAgent(deps, owner, agentId);
  if (!current.ok) throw new Error(current.error.code);
  const { name, description, instructions } = current.value;
  const edited = await editAgent(deps, owner, agentId, {
    name,
    description,
    instructions,
    model: current.value.model.id,
    collectionIds: [collectionId],
  });
  if (!edited.ok) throw new Error(edited.error.code);
}

// fails if: applying a template again tells a person the id or the name of a team agent they do not see (#945)
it("a person applying a template again is not told about a team agent they do not see", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const team = await apply(deps, owner, "support");
  const guide = team.agents.find((agent) => agent.name === "Guide");
  await restrictAgent(deps, owner, guide?.id ?? "", await restrictedCollection(deps, owner));

  const byMember = await apply(deps, member.auth, "support");

  expect(byMember.agents.map((agent) => agent.name)).toEqual(["Triage"]);
  expect(JSON.stringify(byMember)).not.toContain(guide?.id ?? "-");
  expect(byMember.firstTasks.map((task) => task.agent.name)).toEqual(["Triage"]);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "Triage"]);
});

// fails if: restoring a template agent replaced while archived fails, or two active agents hold the template's identity
it("a template agent archived and replaced is restored as an ordinary agent, and the replacement stays the team's", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const first = await apply(deps, owner, "support");
  const original = first.agents.find((agent) => agent.name === "Guide");
  expect((await archiveAgent(deps, owner, original?.id ?? "")).ok).toBe(true);
  const second = await apply(deps, owner, "support");
  const replacement = second.agents.find((agent) => agent.name === "Guide");
  expect(replacement?.id).not.toBe(original?.id);

  const restored = await restoreAgent(deps, owner, original?.id ?? "", { name: "OldGuide" });

  expect(restored.ok && restored.value.name).toBe("OldGuide");
  const third = await apply(deps, owner, "support");
  expect(third.agents.map((agent) => agent.id).sort()).toEqual(second.agents.map((agent) => agent.id).sort());
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "OldGuide", "Triage"]);
});

// fails if: the lead points at an agent the Room refused, or an agent left out is reported as in the Room
it("an agent the team's Room refuses is not its lead and is reported out of the Room", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const team = await apply(deps, owner, "support");
  const roomId = team.roomId ?? "";
  const [triage, guide] = team.agents;
  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: member.auth.userId },
    entryAccess,
  );
  expect(added.ok).toBe(true);
  for (const agent of [triage, guide]) {
    expect((await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: agent?.id ?? "" })).ok).toBe(
      true,
    );
  }
  await restrictAgent(deps, owner, triage?.id ?? "", await restrictedCollection(deps, owner));

  const again = await apply(deps, owner, "support");

  expect(again.agents.map((agent) => [agent.name, agent.inRoom])).toEqual([
    ["Triage", false],
    ["Guide", true],
  ]);
  expect(namesOf((await roomOf(deps, owner, roomId)).agents)).toEqual(["Guide"]);
  expect((await findActiveTeamRoom(deps.db, owner, "support"))?.leadAgentId).toBe(guide?.id);
});

// fails if: namesakes up to Guide9 make the template fail instead of taking the next free name
it("with Guide to Guide9 taken by namesakes, the team's agent is Guide10", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  for (const name of ["Guide", ...Array.from({ length: 8 }, (_, i) => `Guide${i + 2}`)]) {
    const namesake = await createAgent(deps, owner, {
      name,
      description: "Tour guide",
      instructions: "Show people around.",
      model: "gpt-6-luna",
    });
    if (!namesake.ok) throw new Error(namesake.error.code);
  }

  const team = await apply(deps, owner, "support");

  expect(namesOf(team.agents)).toEqual(["Guide10", "Triage"]);
  expect(namesOf((await roomOf(deps, owner, team.roomId)).agents)).toEqual(["Guide10", "Triage"]);
});
