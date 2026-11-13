import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createAgent } from "../agents/index.ts";
import { invitePerson } from "../identity/index.ts";
import {
  answerCompanyStep,
  createWorkspaceWithOnboarding,
  dismissChecklist,
  finishInviteStep,
  getOnboarding,
} from "./onboarding.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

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
it("a new workspace goes through company, team and invite, in order", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOf(deps, ada);

  const steps: string[] = [await stepOf(deps, owner)];
  const answered = await answerCompanyStep(deps, owner, { description: "We sell solar panels to farms." });
  steps.push(answered.ok ? answered.value.step : "refused");
  await createAgent(deps, owner, { name: "Atlas", description: "", instructions: "Be brief.", model: "test-small" });
  steps.push(await stepOf(deps, owner));
  const finished = await finishInviteStep(deps, owner);
  steps.push(finished.ok ? finished.value.step : "refused");

  expect(steps).toEqual(["company", "team", "invite", "done"]);
  expect(finished.ok && finished.value.companyDescription).toBe("We sell solar panels to farms.");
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
});
