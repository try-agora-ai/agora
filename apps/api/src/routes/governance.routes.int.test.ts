import { AgentResponse, GovernanceResponse, MeResponse, Problem, WorkspaceResponse } from "@agora/contracts";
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

// fails if: Governance does not start on Everyone, the Owner's change does not hold, or it reaches another workspace
it("the Owner reads Everyone and changes it to Owners only, which stays in their workspace", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOf(app, deps, ada, "Acme");
  const globex = await ownerOf(app, deps, linus, "Globex");
  const read = async (session: Headers) =>
    expectJson(await app.request("/governance", { headers: session }), 200, GovernanceResponse);
  expect(await read(acme)).toEqual({ agentCreation: "everyone" });

  const changed = await send(app, acme, "PUT", "/governance", { agentCreation: "owners" });

  expect(await expectJson(changed, 200, GovernanceResponse)).toEqual({ agentCreation: "owners" });
  expect(await read(acme)).toEqual({ agentCreation: "owners" });
  expect(await read(globex)).toEqual({ agentCreation: "everyone" });
});

// fails if: a member reads or changes Governance, the refusal does not say why, or a value outside the two is accepted
// by anything but the body's validation
it("a member gets 403 on Governance, and a value other than everyone or owners is a 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);

  const read = await app.request("/governance", { headers: member });
  const change = await send(app, member, "PUT", "/governance", { agentCreation: "owners" });
  const invalid = await send(app, owner, "PUT", "/governance", { agentCreation: "admins" });

  const refusal = { code: "forbidden", title: "Only Owners can manage the workspace's governance" };
  expect(await expectJson(read, 403, Problem)).toMatchObject(refusal);
  expect(await expectJson(change, 403, Problem)).toMatchObject(refusal);
  expect(await expectJson(invalid, 400, Problem)).toMatchObject({
    code: "validation_failed",
    detail: expect.stringMatching(/^agentCreation: /),
  });
  expect(await expectJson(await app.request("/governance", { headers: owner }), 200, GovernanceResponse)).toEqual({
    agentCreation: "everyone",
  });
});

// fails if: with Everyone a member needs a permission to create an agent, or Owners only lets them without one
it("a member creates an agent with Everyone and gets 403 with Owners only", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await memberOf(app, deps, owner, grace);

  await expectJson(await send(app, member, "POST", "/agents", agent("Atlas")), 201, AgentResponse);
  await send(app, owner, "PUT", "/governance", { agentCreation: "owners" });
  const refused = await send(app, member, "POST", "/agents", agent("Hermes"));

  expect((await expectJson(refused, 403, Problem)).code).toBe("forbidden");
});

// fails if: Governance answers someone without a session
it("without a session Governance answers 401", async () => {
  const app = createApp(makeTestDeps());
  expect((await app.request("/governance")).status).toBe(401);
});
