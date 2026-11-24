import {
  CreditUsageResponse,
  InviteSentResponse,
  MemberResponse,
  MembersResponse,
  MeResponse,
  Problem,
} from "@agora/contracts";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const mia = { subject: "google-mia", email: "mia@acme.test", name: "Mia" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const max = { subject: "google-max", email: "max@globex.test", name: "Max" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const userIdOf = (auth: { userId: string }) => `user_${auth.userId}`;

/** #952: Ada owns Acme and names Mia, a member, its Manager; Grace is a member. */
async function acme(app: App, deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const manager = await personIn(deps, owner.auth.workspaceId, mia, "member");
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const named = await send(app, owner.headers, "PUT", `/members/${userIdOf(manager.auth)}/role`, { role: "manager" });
  expect((await expectJson(named, 200, MemberResponse)).role).toBe("manager");
  return { owner, manager, member };
}

async function peopleSeenBy(app: App, session: Headers) {
  const seen = await expectJson(await app.request("/members", { headers: session }), 200, MembersResponse);
  return {
    members: seen.members.map((person) => `${person.name}:${person.role}`),
    invites: seen.invites.map((invite) => invite.email),
  };
}

// fails if: an Owner cannot name a Manager, or the Manager cannot see People, invite, resend, revoke or remove a member
it("a Manager named by an Owner invites, resends, revokes and removes a member", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, manager, member } = await acme(app, deps);

  const me = await expectJson(await app.request("/me", { headers: manager.headers }), 200, MeResponse);
  expect(me.workspace?.role).toBe("manager");
  const invited = await expectJson(
    await send(app, manager.headers, "POST", "/invites", { email: "new@acme.test" }),
    201,
    InviteSentResponse,
  );
  const kept = await expectJson(
    await send(app, manager.headers, "POST", "/invites", { email: "kept@acme.test" }),
    201,
    InviteSentResponse,
  );
  expect((await send(app, manager.headers, "POST", `/invites/${kept.invite.id}/resend`)).status).toBe(200);
  expect((await send(app, manager.headers, "POST", `/invites/${invited.invite.id}/revoke`)).status).toBe(204);
  expect((await send(app, manager.headers, "DELETE", `/members/${userIdOf(member.auth)}`)).status).toBe(204);

  expect(await peopleSeenBy(app, owner.headers)).toEqual({
    members: ["Ada:owner", "Mia:manager"],
    invites: ["kept@acme.test"],
  });
});

// fails if: a Manager reaches All rooms, the Access log, Runs or Governance, assigns a role, allows creating agents or
// removes an Owner (#952: a Manager does not read Rooms nor touch the Owners)
it("a Manager gets 403 on All rooms, the Access log, Runs, Governance and every role change; nothing changes", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, manager, member } = await acme(app, deps);

  const attempts = [
    ["GET", "/rooms/all", undefined],
    ["GET", "/rooms/access-log", undefined],
    ["GET", "/runs", undefined],
    ["GET", "/governance", undefined],
    [
      "PUT",
      "/governance",
      { agentCreation: { rule: "owners", groupIds: [] }, skillCreation: { rule: "everyone", groupIds: [] } },
    ],
    ["PUT", `/members/${userIdOf(member.auth)}/role`, { role: "owner" }],
    ["PUT", `/members/${userIdOf(member.auth)}/role`, { role: "manager" }],
    ["PUT", `/members/${userIdOf(owner.auth)}/role`, { role: "member" }],
    ["PUT", `/members/${userIdOf(manager.auth)}/role`, { role: "owner" }],
    ["PUT", `/members/${userIdOf(member.auth)}/agent-permission`, { allowed: true }],
    ["DELETE", `/members/${userIdOf(owner.auth)}`, undefined],
  ] as const;
  for (const [method, path, body] of attempts) {
    const problem = await expectJson(await send(app, manager.headers, method, path, body), 403, Problem);
    expect(`${method} ${path} ${problem.code}`).toBe(`${method} ${path} forbidden`);
  }

  expect(await peopleSeenBy(app, owner.headers)).toEqual({
    members: ["Ada:owner", "Mia:manager", "Grace:member"],
    invites: [],
  });
});

// fails if: a Manager made member keeps managing people for the rest of the session, or the refusal does not say who may
it("a Manager made member gets 403 on People on the next request", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, manager } = await acme(app, deps);
  expect((await app.request("/members", { headers: manager.headers })).status).toBe(200);

  const demoted = await send(app, owner.headers, "PUT", `/members/${userIdOf(manager.auth)}/role`, { role: "member" });
  expect((await expectJson(demoted, 200, MemberResponse)).role).toBe("member");

  expect(await expectJson(await app.request("/members", { headers: manager.headers }), 403, Problem)).toMatchObject({
    code: "forbidden",
    title: "You can't make this change to the people of the workspace",
    detail:
      "Owners and Managers see People, invite and remove members; only Owners change roles or remove an Owner or a Manager.",
  });
  const invite = await send(app, manager.headers, "POST", "/invites", { email: "late@acme.test" });
  expect((await expectJson(invite, 403, Problem)).code).toBe("forbidden");
});

// fails if: a Manager sees or removes the people of another workspace
it("a Manager gets 404 for a person of another workspace and sees only their own", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { manager } = await acme(app, deps);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const stranger = await personIn(deps, globex.auth.workspaceId, max, "member");

  const removed = await send(app, manager.headers, "DELETE", `/members/${userIdOf(stranger.auth)}`);

  expect((await expectJson(removed, 404, Problem)).code).toBe("not_found");
  expect(await peopleSeenBy(app, manager.headers)).toEqual({
    members: ["Ada:owner", "Mia:manager", "Grace:member"],
    invites: [],
  });
  expect(await peopleSeenBy(app, globex.headers)).toEqual({ members: ["Linus:owner", "Max:member"], invites: [] });
});

// fails if: a Manager does not see Usage, which the founder gave them (ADR-0107), or a member does; #1340: or a Manager
// sees it in dollars
it("a Manager sees the workspace's Usage in credits, and a member still finds none", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { manager, member } = await acme(app, deps);
  const january = "/usage/credits?from=2026-01-01T00:00:00.000Z&to=2026-02-01T00:00:00.000Z&timeZone=UTC";

  const usage = await expectJson(await app.request(january, { headers: manager.headers }), 200, CreditUsageResponse);

  expect(usage).toMatchObject({ agents: [], people: [], days: [], sources: [] });
  expect(usage.costMicroUsd).toBeUndefined();
  expect((await expectJson(await app.request(january, { headers: member.headers }), 404, Problem)).code).toBe(
    "not_found",
  );
});
