import {
  AgentResponse,
  GovernanceResponse,
  GroupResponse,
  MeResponse,
  Problem,
  SkillResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;
type Account = { subject: string; email: string; name: string };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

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

/** The Owner invites `account`, who signs in and joins as a member. */
async function memberOf(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await send(app, owner, "POST", "/invites", { email: account.email });
  const session = await signIn(deps, "google", account);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
  await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return session;
}

const agent = (name: string) => ({ name, description: "", instructions: "Be brief.", model: "test-small" });
const skill = (name: string) => ({
  name,
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  toolIds: [],
});
const everyone = { rule: "everyone", groups: [] };
const unchanged = { rule: "everyone", groupIds: [] };
const ownersOnly = { agentCreation: { rule: "owners", groupIds: [] }, skillCreation: unchanged };

// fails if: Governance does not start on Everyone, the Owner's change does not hold, or it reaches another workspace
it("the Owner reads Everyone and changes it to Owners only, which stays in their workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");
  const read = async (session: Headers) =>
    expectJson(await app.request("/governance", { headers: session }), 200, GovernanceResponse);
  expect(await read(acme)).toEqual({ agentCreation: everyone, skillCreation: everyone });

  const changed = await send(app, acme, "PUT", "/governance", ownersOnly);

  const expected = { agentCreation: { rule: "owners", groups: [] }, skillCreation: everyone };
  expect(await expectJson(changed, 200, GovernanceResponse)).toEqual(expected);
  expect(await read(acme)).toEqual(expected);
  expect(await read(globex)).toEqual({ agentCreation: everyone, skillCreation: everyone });
});

// fails if: a member reads or changes Governance, the refusal does not say why, or a value outside the three is accepted
// by anything but the body's validation
it("a member gets 403 on Governance, and a rule nobody decided is a 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);

  const read = await app.request("/governance", { headers: member });
  const change = await send(app, member, "PUT", "/governance", ownersOnly);
  const invalid = await send(app, owner, "PUT", "/governance", {
    agentCreation: { rule: "admins", groupIds: [] },
    skillCreation: unchanged,
  });

  const refusal = { code: "forbidden", title: "Only Owners can manage the workspace's governance" };
  expect(await expectJson(read, 403, Problem)).toMatchObject(refusal);
  expect(await expectJson(change, 403, Problem)).toMatchObject(refusal);
  expect(await expectJson(invalid, 400, Problem)).toMatchObject({
    code: "validation_failed",
    detail: expect.stringMatching(/^agentCreation\.rule: /),
  });
  expect(await expectJson(await app.request("/governance", { headers: owner }), 200, GovernanceResponse)).toEqual({
    agentCreation: everyone,
    skillCreation: everyone,
  });
});

// fails if: with Everyone a member needs a permission to create an agent, or Owners only lets them without one
it("a member creates an agent with Everyone and gets 403 with Owners only", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);

  await expectJson(await send(app, member, "POST", "/agents", agent("Atlas")), 201, AgentResponse);
  await send(app, owner, "PUT", "/governance", ownersOnly);
  const refused = await send(app, member, "POST", "/agents", agent("Hermes"));

  expect((await expectJson(refused, 403, Problem)).code).toBe("forbidden");
});

// fails if: with groups, a person of a chosen group is refused, one out of it creates, /me tells the screen otherwise,
// or a group of another workspace is accepted (#996)
it("with groups, the person in the group creates agents and Skills, and the one out of it is refused", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const inGroup = await memberOf(app, deps, owner, grace);
  const outOfGroup = await memberOf(app, deps, owner, bea);
  const other = await ownerOf(app, deps, linus, "Globex");
  const group = await expectJson(await send(app, owner, "POST", "/groups", { name: "Builders" }), 201, GroupResponse);
  const foreign = await expectJson(await send(app, other, "POST", "/groups", { name: "Builders" }), 201, GroupResponse);
  const me = async (session: Headers) => expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  const graceId = (await me(inGroup)).user.id;
  expect((await send(app, owner, "PUT", `/groups/${group.id}/members/${graceId}`)).status).toBe(204);
  const groups = { rule: "groups", groupIds: [group.id] };

  const refusedForeign = await send(app, owner, "PUT", "/governance", {
    agentCreation: { rule: "groups", groupIds: [foreign.id] },
    skillCreation: unchanged,
  });
  const changed = await send(app, owner, "PUT", "/governance", { agentCreation: groups, skillCreation: groups });

  expect(await expectJson(refusedForeign, 404, Problem)).toMatchObject({ code: "group_not_found" });
  const chosen = { rule: "groups", groups: [{ id: group.id, name: "Builders" }] };
  expect(await expectJson(changed, 200, GovernanceResponse)).toEqual({ agentCreation: chosen, skillCreation: chosen });
  await expectJson(await send(app, inGroup, "POST", "/agents", agent("Atlas")), 201, AgentResponse);
  await expectJson(await send(app, inGroup, "POST", "/library/skills", skill("Interviews")), 201, SkillResponse);
  expect((await send(app, outOfGroup, "POST", "/agents", agent("Hermes"))).status).toBe(403);
  // Library → Skills answers whoever may not create as if it did not exist (#644).
  expect((await send(app, outOfGroup, "POST", "/library/skills", skill("Notes"))).status).toBe(404);
  const canCreateSkills = async (session: Headers) => (await me(session)).workspace?.canCreateSkills;
  expect([await canCreateSkills(owner), await canCreateSkills(inGroup), await canCreateSkills(outOfGroup)]).toEqual([
    true,
    true,
    false,
  ]);
});

// fails if: Governance answers someone without a session
it("without a session Governance answers 401", async () => {
  const app = createApp(makeTestDeps());
  expect((await app.request("/governance")).status).toBe(401);
});
