import { expect, it } from "vitest";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { type Person, personIn } from "../../testing/people.ts";
import { getAgent, listAgents, saveModelSettings } from "../agents/index.ts";
import { findDefaultRoomId, getRoom } from "../rooms/index.ts";
import { createTeamFromTemplate, listTeamTemplates } from "./create-team.ts";
import { answerCompanyStep, createWorkspaceWithOnboarding, getOnboarding } from "./onboarding.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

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
async function ownerOf(deps: TestDeps, account: typeof ada, name = "Acme"): Promise<Person["auth"]> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

const namesOf = (agents: Array<{ name: string }>) => agents.map((agent) => agent.name).sort();

// fails if: a template does not write its agents, does not put them in the default Room, or uses another model
it("one click writes the Product team on GPT-6 Luna and puts it in General", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  const created = await createTeamFromTemplate(deps, owner, { templateId: "product" });

  if (!created.ok) throw new Error(created.error.code);
  expect(namesOf(created.value.agents)).toEqual(["PM", "Researcher", "Writer"]);
  const roomId = await findDefaultRoomId(deps.db, owner);
  expect(created.value.roomId).toBe(roomId);
  const room = await getRoom(deps, owner, roomId ?? "");
  if (!room.ok) throw new Error(room.error.code);
  expect(namesOf(room.value.agents)).toEqual(["PM", "Researcher", "Writer"]);
  const agents = (await listAgents(deps, owner)).agents;
  expect(agents.map((agent) => [agent.name, agent.model.id, agent.version]).sort()).toEqual([
    ["PM", "gpt-6-luna", 1],
    ["Researcher", "gpt-6-luna", 1],
    ["Writer", "gpt-6-luna", 1],
  ]);
});

// fails if: the workspace's default model is ignored, or a missing GPT-6 Luna falls back to another model silently
it("uses the workspace's default model, and refuses when neither it nor GPT-6 Luna is allowed", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const saved = await saveModelSettings(deps, owner, {
    disabledProviders: [],
    disabledModels: [],
    defaultModelId: "gpt-6-sol",
  });
  if (!saved.ok) throw new Error(saved.error.code);

  const withDefault = await createTeamFromTemplate(deps, owner, { templateId: "support" });

  if (!withDefault.ok) throw new Error(withDefault.error.code);
  const triage = await getAgent(deps, owner, withDefault.value.agents[0]?.id ?? "");
  expect(triage.ok && triage.value.model.id).toBe("gpt-6-sol");

  const plain = makeTestDeps();
  const other = await ownerOf(plain, linus, "Globex");
  expect(await createTeamFromTemplate(plain, other, { templateId: "support" })).toEqual({
    ok: false,
    error: { code: "model_not_supported" },
  });
  expect((await listAgents(plain, other)).agents).toEqual([]);
});

// fails if: the company's description does not reach the agents' instructions
it("puts what the company does in the instructions of each agent", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  await answerCompanyStep(deps, owner, { description: "We sell solar panels to farms." });

  const created = await createTeamFromTemplate(deps, owner, { templateId: "engineering" });

  if (!created.ok) throw new Error(created.error.code);
  const reviewer = await getAgent(deps, owner, created.value.agents[0]?.id ?? "");
  if (!reviewer.ok) throw new Error(reviewer.error.code);
  expect(reviewer.value.instructions).toContain("About the company you work for: We sell solar panels to farms.");
});

// fails if: a second click writes the team twice or fails instead of resuming
it("applying the same template twice keeps one team", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  const [first, second] = await Promise.all([
    createTeamFromTemplate(deps, owner, { templateId: "support" }),
    createTeamFromTemplate(deps, owner, { templateId: "support" }),
  ]);

  expect(first.ok && second.ok).toBe(true);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "Triage"]);
  const room = await getRoom(deps, owner, (await findDefaultRoomId(deps.db, owner)) ?? "");
  expect(room.ok && namesOf(room.value.agents)).toEqual(["Guide", "Triage"]);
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
});

// fails if: a member who may create agents but is not admin of General gets an error instead of the agents
it("a member allowed to create agents gets them in the catalog, outside General they do not administer", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");

  const created = await createTeamFromTemplate(deps, member.auth, { templateId: "support" });

  if (!created.ok) throw new Error(created.error.code);
  expect(created.value.roomId).toBe(null);
  expect(namesOf((await listAgents(deps, owner)).agents)).toEqual(["Guide", "Triage"]);
});

// fails if: a team template reaches another workspace or its default Room
it("a team written in one workspace is not seen in another", async () => {
  const deps = withLuna();
  const acme = await ownerOf(deps, ada);
  const globex = await ownerOf(deps, linus, "Globex");

  await createTeamFromTemplate(deps, acme, { templateId: "product" });

  expect((await listAgents(deps, globex)).agents).toEqual([]);
  const globexRoom = await getRoom(deps, globex, (await findDefaultRoomId(deps.db, globex)) ?? "");
  expect(globexRoom.ok && globexRoom.value.agents).toEqual([]);
  const onboarding = await getOnboarding(deps, globex);
  expect(onboarding.ok && onboarding.value.step).toBe("company");
});

// fails if: an unknown template writes anything, or "Start from scratch" writes agents
it("an unknown template is not found, and Start from scratch writes no agent", async () => {
  const deps = withLuna();
  const owner = await ownerOf(deps, ada);

  expect(await createTeamFromTemplate(deps, owner, { templateId: "sales" })).toEqual({
    ok: false,
    error: { code: "template_not_found" },
  });
  expect(await createTeamFromTemplate(deps, owner, { templateId: "scratch" })).toEqual({
    ok: true,
    value: { agents: [], roomId: null },
  });
  expect((await listAgents(deps, owner)).agents).toEqual([]);
});
