import {
  CreatedTeamResponse,
  MeResponse,
  OnboardingResponse,
  Problem,
  RoomResponse,
  TeamTemplateListResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { recordMetricsInMemory } from "@agora/telemetry/testing/metrics";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function ownerOf(app: App, deps: TestDeps, account: Account, name: string) {
  const session = await signIn(deps, "google", account);
  await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  return session;
}

async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await send(app, owner, "POST", "/invites", { email: account.email });
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

/** The test catalog has no GPT-6 Luna: the Owner chooses the default model, as Manage → Models does. */
async function chooseDefaultModel(app: App, owner: Headers) {
  const res = await send(app, owner, "PUT", "/models", {
    disabledProviders: [],
    disabledModels: [],
    defaultModelId: "test-small",
  });
  expect(res.status).toBe(200);
}

// fails if: a workspace created from the web does not start its first run, or a step's answer is not kept
it("the Owner of a new workspace walks the first run, and it resumes from the server", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const first = await expectJson(await app.request("/onboarding", { headers: owner }), 200, OnboardingResponse);
  const company = await expectJson(
    await send(app, owner, "PUT", "/onboarding/company", { description: "  We sell solar panels to farms. " }),
    200,
    OnboardingResponse,
  );
  const resumed = await expectJson(await app.request("/onboarding", { headers: owner }), 200, OnboardingResponse);

  expect(first.step).toBe("company");
  expect(company.step).toBe("team");
  expect(resumed).toEqual(company);
  expect(resumed.companyDescription).toBe("We sell solar panels to farms.");
});

// fails if: the route does not write the team into its own Room, name the Room by its public id, or leaves out the
// suggested Tools and the first tasks
it("POST /team-templates/:id/team writes the team into a Room of its own with one click", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  await chooseDefaultModel(app, owner);

  const listed = await expectJson(
    await app.request("/team-templates", { headers: owner }),
    200,
    TeamTemplateListResponse,
  );
  const team = await expectJson(
    await send(app, owner, "POST", "/team-templates/product/team"),
    201,
    CreatedTeamResponse,
  );

  expect(listed.canCreate).toBe(true);
  expect(listed.templates.map((template) => template.id)).toEqual([
    "support",
    "sales",
    "marketing",
    "operations",
    "product",
    "engineering",
    "scratch",
  ]);
  const product = listed.templates.find((template) => template.id === "product");
  expect(product?.suggestedTools).toEqual(["Linear", "Notion", "Figma", "Slack"]);
  expect(product?.firstTasks.map((task) => task.agent)).toEqual(["PM", "Researcher", "Writer"]);
  expect(team.agents.map((agent) => agent.name)).toEqual(["PM", "Researcher", "Writer"]);
  expect(team.agents.map((agent) => agent.inRoom)).toEqual([true, true, true]);
  expect(team.firstTasks.map((task) => task.agent)).toEqual(team.agents.map(({ id, name }) => ({ id, name })));
  const room = await expectJson(await app.request(`/rooms/${team.roomId}`, { headers: owner }), 200, RoomResponse);
  expect(room.name).toBe("Product");
  expect(room.agents.map((agent) => agent.name).sort()).toEqual(["PM", "Researcher", "Writer"]);
  const onboarding = await expectJson(await app.request("/onboarding", { headers: owner }), 200, OnboardingResponse);
  expect(onboarding.teamTemplate).toBe("product");
  expect(onboarding.checklist.items.find((item) => item.id === "team")?.done).toBe(true);
});

// fails if: a member reads the setup, or a refusal by Governance is not 403 with its code
it("a member gets 404 for the onboarding, and 403 for a team when Owners only create agents", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, bea);
  await send(app, owner, "PUT", "/governance", { agentCreation: { rule: "owners", groupIds: [] } });

  const onboarding = await app.request("/onboarding", { headers: member });
  const dismissed = await send(app, member, "POST", "/onboarding/checklist/dismiss");
  const team = await send(app, member, "POST", "/team-templates/support/team");

  expect((await expectJson(onboarding, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(dismissed, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(team, 403, Problem)).code).toBe("forbidden");
});

// fails if: one workspace's onboarding answers reach another, or an unknown template is not 404
it("each workspace has its own onboarding, and an unknown template is not found", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");

  await send(app, acme, "PUT", "/onboarding/company", { description: "Acme sells anvils." });
  const theirs = await expectJson(await app.request("/onboarding", { headers: globex }), 200, OnboardingResponse);
  const unknown = await send(app, acme, "POST", "/team-templates/legal/team");

  expect([theirs.step, theirs.companyDescription]).toEqual(["company", null]);
  expect((await expectJson(unknown, 404, Problem)).code).toBe("not_found");
});

// fails if: a skipped step is not kept by the server, the end of the first run has no Room to open, or a step is not
// counted by step and outcome, or is counted with what the Owner wrote (#1412, ADR-0172)
it("the Owner skips every step, lands in General, and each step is counted done or skipped", async () => {
  const counted = recordMetricsInMemory();
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const company = await send(app, owner, "PUT", "/onboarding/company", {
    description: "We sell anvils.",
    area: "sales",
    name: "Acme Anvils",
  });
  await send(app, owner, "POST", "/team-templates/scratch/team");
  const knowledge = await send(app, owner, "POST", "/onboarding/knowledge/done");
  const invite = await send(app, owner, "POST", "/onboarding/invite/done");
  const plan = await send(app, owner, "POST", "/onboarding/plan/done", { choice: "trial" });
  const done = await expectJson(plan, 200, OnboardingResponse);
  const me = await expectJson(await app.request("/me", { headers: owner }), 200, MeResponse);
  const general = await expectJson(
    await app.request(`/rooms/${done.landingRoomId}`, { headers: owner }),
    200,
    RoomResponse,
  );

  expect((await expectJson(company, 200, OnboardingResponse)).companyArea).toBe("sales");
  expect((await expectJson(knowledge, 200, OnboardingResponse)).step).toBe("invite");
  expect((await expectJson(invite, 200, OnboardingResponse)).step).toBe("plan");
  expect(done.step).toBe("done");
  expect(me.workspace?.name).toBe("Acme Anvils");
  expect(general.name).toBe("General");
  expect((await counted("agora.onboarding.step.count")).flatMap((metric) => metric.points)).toEqual([
    { attributes: { "agora.onboarding.step": "company", "agora.onboarding.step_outcome": "done" }, value: 1 },
    { attributes: { "agora.onboarding.step": "team", "agora.onboarding.step_outcome": "skipped" }, value: 1 },
    { attributes: { "agora.onboarding.step": "knowledge", "agora.onboarding.step_outcome": "skipped" }, value: 1 },
    { attributes: { "agora.onboarding.step": "invite", "agora.onboarding.step_outcome": "skipped" }, value: 1 },
    { attributes: { "agora.onboarding.step": "plan", "agora.onboarding.step_outcome": "skipped" }, value: 1 },
  ]);
});

// fails if: a member, or the Owner of another workspace, leaves a step of the first run that is not theirs
it("a member gets 404 for the knowledge and plan steps, and an unknown plan choice is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, bea);

  const knowledge = await send(app, member, "POST", "/onboarding/knowledge/done");
  const plan = await send(app, member, "POST", "/onboarding/plan/done", { choice: "trial" });
  const unknown = await send(app, owner, "POST", "/onboarding/plan/done", { choice: "free" });

  expect((await expectJson(knowledge, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(plan, 404, Problem)).code).toBe("not_found");
  expect((await expectJson(unknown, 400, Problem)).code).toBe("validation_failed");
});

// fails if: a description over the limit or on several lines is kept
it("PUT /onboarding/company refuses a description that is too long or on several lines", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const long = await send(app, owner, "PUT", "/onboarding/company", { description: "a".repeat(301) });
  const lines = await send(app, owner, "PUT", "/onboarding/company", { description: "one\ntwo" });

  expect((await expectJson(long, 400, Problem)).code).toBe("validation_failed");
  expect((await expectJson(lines, 400, Problem)).code).toBe("validation_failed");
});
