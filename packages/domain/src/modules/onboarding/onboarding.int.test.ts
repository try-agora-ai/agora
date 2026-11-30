import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { linearTool, toolServerFor } from "../../testing/tools.ts";
import { createAgent } from "../agents/index.ts";
import { findWorkspacePlan } from "../billing/index.ts";
import { findWorkspace, invitePerson } from "../identity/index.ts";
import { findActiveTeamRoom, findDefaultRoomId } from "../rooms/index.ts";
import { createTeamFromTemplate } from "./create-team.ts";
import {
  answerCompanyStep,
  createWorkspaceWithOnboarding,
  dismissChecklist,
  finishInviteStep,
  finishKnowledgeStep,
  finishPlanStep,
  getOnboarding,
} from "./onboarding.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

async function ownerOf(deps: TestDeps, account: typeof ada, name = "Acme"): Promise<AuthContext> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

const stepOf = async (deps: TestDeps, auth: AuthContext) => {
  const read = await getOnboarding(deps, auth);
  return read.ok ? read.value.step : read.error.code;
};

const doneOf = async (deps: TestDeps, auth: AuthContext) => {
  const read = await getOnboarding(deps, auth);
  if (!read.ok) throw new Error(read.error.code);
  return Object.fromEntries(read.value.checklist.items.map((item) => [item.id, item.done]));
};

// fails if: the steps do not follow the order, or a step's answer is not kept
it("a new workspace goes through company, team, knowledge, invite and plan, in order", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);

  const steps: string[] = [await stepOf(deps, owner)];
  const answered = await answerCompanyStep(deps, owner, { description: "We sell solar panels to farms." });
  steps.push(answered.ok ? answered.value.step : "refused");
  await createAgent(deps, owner, { name: "Atlas", description: "", instructions: "Be brief.", model: "test-small" });
  steps.push(await stepOf(deps, owner));
  const knowledge = await finishKnowledgeStep(deps, owner);
  steps.push(knowledge.ok ? knowledge.value.step : "refused");
  const invited = await finishInviteStep(deps, owner);
  steps.push(invited.ok ? invited.value.step : "refused");
  const finished = await finishPlanStep(deps, owner, { choice: "trial" });
  steps.push(finished.ok ? finished.value.step : "refused");

  expect(steps).toEqual(["company", "team", "knowledge", "invite", "plan", "done"]);
  expect(finished.ok && finished.value.companyDescription).toBe("We sell solar panels to farms.");
});

// fails if: a skipped step is not kept, the Trial changes, or the end of the first run has no Room to open
it("skipping every step ends the first run on the Trial, landing in General", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);

  await answerCompanyStep(deps, owner, { description: null });
  const scratch = await createTeamFromTemplate(deps, owner, { templateId: "scratch" });
  await finishKnowledgeStep(deps, owner);
  await finishInviteStep(deps, owner);
  const finished = await finishPlanStep(deps, owner, { choice: "trial" });
  const again = await getOnboarding(deps, owner);
  const plan = await findWorkspacePlan(deps, owner);

  expect(scratch.ok && scratch.value.roomId).toBe(null);
  expect(finished.ok && [finished.value.step, finished.value.teamTemplate]).toEqual(["done", "scratch"]);
  expect(again.ok && again.value.landingRoomId).toBe(await findDefaultRoomId(deps.db, owner));
  expect(plan?.plan).toBe("trial");
});

// fails if: the end of the first run opens General though the Owner's first team has a Room of its own
it("the first run lands in the Room of the first team applied", async () => {
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
  });
  const owner = await ownerOf(deps, ada);

  await answerCompanyStep(deps, owner, { description: null, area: "support" });
  const support = await createTeamFromTemplate(deps, owner, { templateId: "support" });
  await createTeamFromTemplate(deps, owner, { templateId: "sales" });
  const read = await getOnboarding(deps, owner);

  expect(support.ok).toBe(true);
  expect(read.ok && read.value.landingRoomId).toBe((await findActiveTeamRoom(deps.db, owner, "support"))?.id);
  expect(read.ok && [read.value.step, read.value.teamTemplate, read.value.companyArea]).toEqual([
    "knowledge",
    "support",
    "support",
  ]);
});

// fails if: the workspace step does not keep the area or the new name
it("the workspace step keeps the company's area and renames the workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada, "acme");

  const answered = await answerCompanyStep(deps, owner, {
    description: "We sell solar panels to farms.",
    area: "sales",
    name: "Acme Solar",
  });

  expect(answered.ok && [answered.value.step, answered.value.companyArea]).toEqual(["team", "sales"]);
  expect((await findWorkspace(deps.db, owner, owner.workspaceId))?.name).toBe("Acme Solar");
});

// fails if: skipping the company step leaves the flow stuck, or an empty answer is kept as a description
it("skipping the company step moves on with no description", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);

  const skipped = await answerCompanyStep(deps, owner, { description: null });

  expect(skipped.ok && [skipped.value.step, skipped.value.companyDescription]).toEqual(["team", null]);
});

// fails if: a row of the checklist reads anything but the workspace's data
it("the checklist reads each row from the workspace's data and stays dismissed", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);
  const before = await doneOf(deps, owner);

  await createAgent(deps, owner, { name: "Atlas", description: "", instructions: "Be brief.", model: "test-small" });
  const invited = await invitePerson(deps, owner, { email: "bea@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  const after = await doneOf(deps, owner);
  const dismissed = await dismissChecklist(deps, owner);

  expect(before).toEqual({ team: false, tool: false, knowledge: false, invite: false, ask: false });
  expect(after).toEqual({ team: true, tool: false, knowledge: false, invite: true, ask: false });
  expect(dismissed.ok && dismissed.value.checklist.dismissed).toBe(true);
});

// fails if: a person who is not an Owner sees or changes the setup, or one workspace reads another's
it("only the workspace's Owner sees and changes its setup", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const manager = await personIn(deps, owner.workspaceId, { ...bea, subject: "g-m", email: "m@acme.test" }, "manager");
  const globex = await ownerOf(deps, linus, "Globex");

  await answerCompanyStep(deps, globex, { description: "Globex makes widgets." });

  expect(await getOnboarding(deps, member.auth)).toEqual({ ok: false, error: { code: "onboarding_not_found" } });
  expect(await getOnboarding(deps, manager.auth)).toEqual({ ok: false, error: { code: "onboarding_not_found" } });
  expect(await answerCompanyStep(deps, member.auth, { description: "x" })).toEqual({
    ok: false,
    error: { code: "onboarding_not_found" },
  });
  const acme = await getOnboarding(deps, owner);
  expect(acme.ok && [acme.value.step, acme.value.companyDescription]).toEqual(["company", null]);
});

// fails if: a workspace created before the first-run setup shows the steps
it("a workspace without the setup's row has no onboarding", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  expect(await getOnboarding(deps, owner.auth)).toEqual({ ok: false, error: { code: "onboarding_not_found" } });
  expect(await dismissChecklist(deps, owner.auth)).toEqual({ ok: false, error: { code: "onboarding_not_found" } });
  expect(await finishPlanStep(deps, owner.auth, { choice: "trial" })).toEqual({
    ok: false,
    error: { code: "onboarding_not_found" },
  });
});

// fails if: a person who is not an Owner skips a step of the new ones, or the skip crosses workspaces
it("only the Owner skips the knowledge and plan steps, in their own workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const globex = await ownerOf(deps, linus, "Globex");
  for (const auth of [owner, globex]) await answerCompanyStep(deps, auth, { description: null });
  for (const auth of [owner, globex]) await createTeamFromTemplate(deps, auth, { templateId: "scratch" });

  const refused = await finishKnowledgeStep(deps, member.auth);
  await finishKnowledgeStep(deps, globex);

  expect(refused).toEqual({ ok: false, error: { code: "onboarding_not_found" } });
  expect(await stepOf(deps, owner)).toBe("knowledge");
  expect(await stepOf(deps, globex)).toBe("invite");
});

const endedOf = async (deps: TestDeps, auth: AuthContext) => {
  const read = await getOnboarding(deps, auth);
  return read.ok ? read.value.ended : read.error.code;
};

// fails if: a Tool connected in the Library, or a teammate invited, does not end its step, or ends it more than once
// (#1412, ADR-0172: each step is counted once, however it ended)
it("a Tool and an invite end their steps by the data, once each", async () => {
  linear = await startFakeLinearMcpServer("lin_api_onboarding");
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const owner = await ownerOf(deps, ada);
  await answerCompanyStep(deps, owner, { description: null });
  await createTeamFromTemplate(deps, owner, { templateId: "scratch" });

  await linearTool(deps, owner, linear, { token: "lin_api_onboarding" });
  const invited = await invitePerson(deps, owner, { email: "bea@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  const first = await endedOf(deps, owner);
  const again = await endedOf(deps, owner);
  const skippedAfter = await finishKnowledgeStep(deps, owner);

  expect(first).toEqual([
    { step: "knowledge", outcome: "done" },
    { step: "invite", outcome: "done" },
  ]);
  expect(again).toEqual([]);
  expect(skippedAfter.ok && [skippedAfter.value.step, skippedAfter.value.ended]).toEqual(["plan", []]);
});

// fails if: a second team applied in the same step ends it again, or leaving a step reports it twice
it("the team step ends with the first team applied, and each step left is reported once", async () => {
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
  });
  const owner = await ownerOf(deps, ada);

  const company = await answerCompanyStep(deps, owner, { description: "We sell anvils.", area: "sales" });
  const companyAgain = await answerCompanyStep(deps, owner, { description: null });
  const sales = await createTeamFromTemplate(deps, owner, { templateId: "sales" });
  const support = await createTeamFromTemplate(deps, owner, { templateId: "support" });
  const knowledge = await finishKnowledgeStep(deps, owner);
  const plan = await finishPlanStep(deps, owner, { choice: "checkout" });

  expect(company.ok && company.value.ended).toEqual([{ step: "company", outcome: "done" }]);
  expect(companyAgain.ok && companyAgain.value.ended).toEqual([]);
  expect([sales.ok && sales.value.endedTeamStep, support.ok && support.value.endedTeamStep]).toEqual(["done", null]);
  expect(knowledge.ok && knowledge.value.ended).toEqual([{ step: "knowledge", outcome: "skipped" }]);
  expect(plan.ok && plan.value.ended).toEqual([{ step: "plan", outcome: "done" }]);
});

// fails if: a reading that loses the race to end a step by the data answers with the step already ended (#1412)
it("readings at the same time all answer past the step the data ended, and count it once", async () => {
  linear = await startFakeLinearMcpServer("lin_api_onboarding");
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const owner = await ownerOf(deps, ada);
  await answerCompanyStep(deps, owner, { description: null });
  await createTeamFromTemplate(deps, owner, { templateId: "scratch" });
  await linearTool(deps, owner, linear, { token: "lin_api_onboarding" });

  const reads = await Promise.all(Array.from({ length: 6 }, () => getOnboarding(deps, owner)));

  expect(reads.map((read) => (read.ok ? read.value.step : read.error.code))).toEqual(Array(6).fill("invite"));
  expect(reads.flatMap((read) => (read.ok ? read.value.ended : []))).toEqual([{ step: "knowledge", outcome: "done" }]);
});

// fails if: two teams applied at once end the step twice, or the outcome counted is not the template that stays
// recorded (#1412)
it("two teams applied at once end the team step once, with the outcome of the template recorded", async () => {
  const deps = makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
  });
  const owner = await ownerOf(deps, ada);
  await answerCompanyStep(deps, owner, { description: null });

  const applied = await Promise.all(
    ["scratch", "sales", "scratch", "support"].map((templateId) => createTeamFromTemplate(deps, owner, { templateId })),
  );
  const read = await getOnboarding(deps, owner);

  const ended = applied.flatMap((result) =>
    result.ok && result.value.endedTeamStep ? [result.value.endedTeamStep] : [],
  );
  const recorded = read.ok ? read.value.teamTemplate : null;
  expect(ended).toHaveLength(1);
  expect(ended[0]).toBe(recorded === "scratch" ? "skipped" : "done");
  expect(read.ok && read.value.step).toBe("knowledge");
});
