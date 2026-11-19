import {
  AgentResponse,
  GroupResponse,
  InvitePreviewResponse,
  InviteSentResponse,
  MemberResponse,
  MembersResponse,
  MeResponse,
  Problem,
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
  const workspace = await expectJson(await send(app, session, "POST", "/workspaces", { name }), 201, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, workspace, userId: me.user.id };
}

const tokenSentTo = (deps: TestDeps, email: string) =>
  new URL(deps.mailer.lastLinkTo(email)).hash.replace(/^#token=/, "");

/** The Owner invites `account`, who signs in and clicks "Join workspace". */
async function joined(app: App, deps: TestDeps, owner: Headers, account: Account) {
  await expectJson(await send(app, owner, "POST", "/invites", { email: account.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", account);
  const accepted = await send(app, session, "POST", "/invites/accept", { token: tokenSentTo(deps, account.email) });
  await expectJson(accepted, 200, WorkspaceResponse);
  const me = await expectJson(await app.request("/me", { headers: session }), 200, MeResponse);
  return { session, userId: me.user.id };
}

const summary = (members: MembersResponse) => ({
  members: members.members.map((member) => `${member.name}:${member.role}:${member.canCreateAgents}`),
  invites: members.invites.map((invite) => `${invite.email}:${invite.status}`),
});

async function membersSeenBy(app: App, session: Headers) {
  return summary(await expectJson(await app.request("/members", { headers: session }), 200, MembersResponse));
}

// fails if: the invite journey through the routes does not end with the person in Members as a member
it("an Owner invites; the person sees who invited, joins on Join workspace and appears in Members", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  const invited = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: "Grace@Acme.test" }),
    201,
    InviteSentResponse,
  );
  expect(invited).toEqual({
    invite: {
      id: expect.stringMatching(/^invite_/),
      email: "grace@acme.test",
      status: "pending",
      expiresAt: "2026-01-08T00:00:00.000Z",
      inviterName: "Ada",
    },
    resent: false,
    emailSent: true,
    link: null,
  });
  const session = await signIn(deps, "google", grace);
  const token = tokenSentTo(deps, grace.email);

  const preview = await send(app, session, "POST", "/invites/preview", { token });
  expect(await expectJson(preview, 200, InvitePreviewResponse)).toEqual({
    workspaceName: "Acme",
    inviterName: "Ada",
    nameRequired: false,
  });
  // Closing the screen here: not in the workspace, sees nothing of it, the invite stays pending.
  expect((await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).workspace).toBeNull();
  expect((await expectJson(await app.request("/members", { headers: session }), 403, Problem)).code).toBe(
    "workspace_required",
  );
  expect(await membersSeenBy(app, owner.session)).toEqual({
    members: ["Ada:owner:true"],
    invites: ["grace@acme.test:pending"],
  });

  const accepted = await send(app, session, "POST", "/invites/accept", { token });

  expect(await expectJson(accepted, 200, WorkspaceResponse)).toEqual(owner.workspace);
  expect((await expectJson(await app.request("/me", { headers: session }), 200, MeResponse)).workspace?.role).toBe(
    "member",
  );
  expect(await membersSeenBy(app, owner.session)).toEqual({
    members: ["Ada:owner:true", "Grace:member:true"],
    invites: [],
  });
});

// fails if: a member reaches any route that manages people or invites
it("a member gets 403 forbidden on every route that manages people and invites, and nothing changes", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await joined(app, deps, owner.session, grace);
  const pending = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: "new@acme.test" }),
    201,
    InviteSentResponse,
  );

  const attempts = [
    ["GET", "/members", undefined],
    ["POST", "/invites", { email: "x@acme.test" }],
    ["POST", `/invites/${pending.invite.id}/resend`, undefined],
    ["POST", `/invites/${pending.invite.id}/revoke`, undefined],
    ["PUT", `/members/${member.userId}/role`, { role: "owner" }],
    ["PUT", `/members/${owner.userId}/role`, { role: "member" }],
    ["PUT", `/members/${member.userId}/agent-permission`, { allowed: true }],
    ["PUT", `/members/${owner.userId}/agent-permission`, { allowed: false }],
    ["DELETE", `/members/${owner.userId}`, undefined],
  ] as const;
  for (const [method, path, body] of attempts) {
    const problem = await expectJson(await send(app, member.session, method, path, body), 403, Problem);
    expect(`${method} ${path} ${problem.code}`).toBe(`${method} ${path} forbidden`);
  }

  expect(await membersSeenBy(app, owner.session)).toEqual({
    members: ["Ada:owner:true", "Grace:member:true"],
    invites: ["new@acme.test:pending"],
  });
});

// fails if: an Owner of another workspace sees or changes the people and invites of this one
it("an Owner of another workspace gets 404 for this workspace's people and invites, and sees only their own", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await joined(app, deps, owner.session, grace);
  const pending = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: "new@acme.test" }),
    201,
    InviteSentResponse,
  );
  const outsider = await ownerOf(app, deps, linus, "Globex");

  const attempts = [
    ["POST", `/invites/${pending.invite.id}/resend`, undefined],
    ["POST", `/invites/${pending.invite.id}/revoke`, undefined],
    ["PUT", `/members/${member.userId}/role`, { role: "owner" }],
    ["PUT", `/members/${member.userId}/agent-permission`, { allowed: true }],
    ["DELETE", `/members/${member.userId}`, undefined],
  ] as const;
  for (const [method, path, body] of attempts) {
    const problem = await expectJson(await send(app, outsider.session, method, path, body), 404, Problem);
    expect(`${method} ${path} ${problem.code}`).toBe(`${method} ${path} not_found`);
  }

  expect(await membersSeenBy(app, outsider.session)).toEqual({ members: ["Linus:owner:true"], invites: [] });
  expect(await membersSeenBy(app, owner.session)).toEqual({
    members: ["Ada:owner:true", "Grace:member:true"],
    invites: ["new@acme.test:pending"],
  });
});

// fails if: the only Owner can be demoted or removed, or the refusal does not say why
it("demoting or removing the only Owner answers 409 last_owner; a promoted member then can", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await joined(app, deps, owner.session, grace);

  const demote = await send(app, owner.session, "PUT", `/members/${owner.userId}/role`, { role: "member" });
  const remove = await send(app, owner.session, "DELETE", `/members/${owner.userId}`);
  for (const res of [demote, remove]) {
    expect(await expectJson(res, 409, Problem)).toMatchObject({
      code: "last_owner",
      title: "The workspace needs at least one Owner",
    });
  }

  const promoted = await send(app, owner.session, "PUT", `/members/${member.userId}/role`, { role: "owner" });
  expect((await expectJson(promoted, 200, MemberResponse)).role).toBe("owner");
  const demotedByNewOwner = await send(app, member.session, "PUT", `/members/${owner.userId}/role`, {
    role: "member",
  });
  expect((await expectJson(demotedByNewOwner, 200, MemberResponse)).role).toBe("member");
});

// fails if: a removed person keeps access, even for one more request
it("a removed person gets 401 on the next request", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await joined(app, deps, owner.session, grace);
  expect((await app.request("/rooms", { headers: member.session })).status).toBe(200);

  const removed = await send(app, owner.session, "DELETE", `/members/${member.userId}`);

  expect(removed.status).toBe(204);
  expect((await expectJson(await app.request("/rooms", { headers: member.session }), 401, Problem)).code).toBe(
    "unauthorized",
  );
  expect(await membersSeenBy(app, owner.session)).toEqual({ members: ["Ada:owner:true"], invites: [] });
});

// fails if: "Allow creating agents" does not set the permission, or "Stop allowing" does not clear it
it("an Owner allows a member to create agents and stops allowing it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const member = await joined(app, deps, owner.session, grace);
  const path = `/members/${member.userId}/agent-permission`;
  // #1115: the permission counts under Owners only; a new workspace lets everyone create agents.
  const ownersOnly = { rule: "owners", groupIds: [] };
  const rule = { agentCreation: ownersOnly, skillCreation: { rule: "everyone", groupIds: [] } };
  expect((await send(app, owner.session, "PUT", "/governance", rule)).status).toBe(200);

  const allowed = await expectJson(await send(app, owner.session, "PUT", path, { allowed: true }), 200, MemberResponse);
  expect(allowed).toEqual({
    userId: member.userId,
    name: "Grace",
    email: "grace@acme.test",
    photoVersion: null,
    role: "member",
    canCreateAgents: true,
    allowedToCreateAgents: true,
  });
  expect((await membersSeenBy(app, owner.session)).members).toEqual(["Ada:owner:true", "Grace:member:true"]);

  await expectJson(await send(app, owner.session, "PUT", path, { allowed: false }), 200, MemberResponse);
  expect((await membersSeenBy(app, owner.session)).members).toEqual(["Ada:owner:true", "Grace:member:false"]);
});

// fails if: People's "Can create agents" says something other than what creating an agent decides under the
// workspace's rule (#1115), or a group of another workspace counts
it("People shows who can create agents under Everyone, Owners only and groups, as creating one decides", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const inGroup = await joined(app, deps, owner.session, grace);
  const allowed = await joined(app, deps, owner.session, bea);
  const other = await ownerOf(app, deps, linus, "Globex");
  const group = await expectJson(
    await send(app, owner.session, "POST", "/groups", { name: "Builders" }),
    201,
    GroupResponse,
  );
  expect((await send(app, owner.session, "PUT", `/groups/${group.id}/members/${inGroup.userId}`)).status).toBe(204);
  const foreign = await expectJson(
    await send(app, other.session, "POST", "/groups", { name: "Builders" }),
    201,
    GroupResponse,
  );
  expect((await send(app, other.session, "PUT", `/groups/${foreign.id}/members/${other.userId}`)).status).toBe(204);
  const allowPath = `/members/${allowed.userId}/agent-permission`;
  await expectJson(await send(app, owner.session, "PUT", allowPath, { allowed: true }), 200, MemberResponse);
  await expectJson(await send(app, owner.session, "PUT", allowPath, { allowed: false }), 200, MemberResponse);
  const people = async () =>
    (await expectJson(await app.request("/members", { headers: owner.session }), 200, MembersResponse)).members.map(
      (person) => `${person.name}:${person.canCreateAgents}:${person.allowedToCreateAgents}`,
    );
  const rule = (agentCreation: unknown) =>
    send(app, owner.session, "PUT", "/governance", {
      agentCreation,
      skillCreation: { rule: "everyone", groupIds: [] },
    });
  let created = 0;
  const creates = async (session: Headers) => {
    created += 1;
    const body = { name: `Agent ${created}`, description: "", instructions: "Be brief.", model: "test-small" };
    const res = await send(app, session, "POST", "/agents", body);
    if (res.status === 201) await expectJson(res, 201, AgentResponse);
    return res.status === 201;
  };
  const decided = async () => [
    `Ada:${await creates(owner.session)}`,
    `Grace:${await creates(inGroup.session)}`,
    `Bea:${await creates(allowed.session)}`,
  ];

  expect(await people()).toEqual(["Ada:true:false", "Grace:true:false", "Bea:true:false"]);
  expect(await decided()).toEqual(["Ada:true", "Grace:true", "Bea:true"]);

  expect((await rule({ rule: "owners", groupIds: [] })).status).toBe(200);
  await expectJson(await send(app, owner.session, "PUT", allowPath, { allowed: true }), 200, MemberResponse);
  expect(await people()).toEqual(["Ada:true:false", "Grace:false:false", "Bea:true:true"]);
  expect(await decided()).toEqual(["Ada:true", "Grace:false", "Bea:true"]);

  await expectJson(await send(app, owner.session, "PUT", allowPath, { allowed: false }), 200, MemberResponse);
  expect((await rule({ rule: "groups", groupIds: [group.id] })).status).toBe(200);
  expect(await people()).toEqual(["Ada:true:false", "Grace:true:false", "Bea:false:false"]);
  expect(await decided()).toEqual(["Ada:true", "Grace:true", "Bea:false"]);
});

// fails if: a person of the workspace can be invited, or inviting again creates a second invite
it("inviting a person of the workspace answers 409; inviting a pending email again answers 200 with the same invite", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  await joined(app, deps, owner.session, grace);
  const first = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: "new@acme.test" }),
    201,
    InviteSentResponse,
  );

  const member = await send(app, owner.session, "POST", "/invites", { email: "grace@acme.test" });
  const again = await send(app, owner.session, "POST", "/invites", { email: "NEW@acme.test" });
  const invalid = await send(app, owner.session, "POST", "/invites", { email: "not-an-email" });

  expect((await expectJson(member, 409, Problem)).code).toBe("already_a_member");
  const renewed = await expectJson(again, 200, InviteSentResponse);
  expect({ id: renewed.invite.id, resent: renewed.resent }).toEqual({ id: first.invite.id, resent: true });
  expect((await expectJson(invalid, 400, Problem)).code).toBe("validation_failed");
  expect((await membersSeenBy(app, owner.session)).invites).toEqual(["new@acme.test:pending"]);
});

// fails if: a link that cannot be used adds the person, or the answer does not say why
it("a revoked link, a used link and another person's link add nobody, each with its reason", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");
  const revoked = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: "rev@acme.test" }),
    201,
    InviteSentResponse,
  );
  const revokedToken = tokenSentTo(deps, "rev@acme.test");
  expect((await send(app, owner.session, "POST", `/invites/${revoked.invite.id}/revoke`)).status).toBe(204);
  await joined(app, deps, owner.session, grace);
  const usedToken = tokenSentTo(deps, grace.email);
  await send(app, owner.session, "POST", "/invites", { email: "someone@acme.test" });
  const othersToken = tokenSentTo(deps, "someone@acme.test");

  const rev = await signIn(deps, "google", { subject: "g-rev", email: "rev@acme.test", name: "R" });
  const graceAgain = await signIn(deps, "google", grace);
  const stranger = await signIn(deps, "google", { subject: "g-x", email: "x@acme.test", name: "X" });

  const answers = [
    await send(app, rev, "POST", "/invites/accept", { token: revokedToken }),
    await send(app, graceAgain, "POST", "/invites/preview", { token: usedToken }),
    await send(app, stranger, "POST", "/invites/accept", { token: othersToken }),
    await send(app, stranger, "POST", "/invites/accept", { token: "never-issued" }),
  ];
  const problems = await Promise.all(
    answers.map((res) => res.json().then((body) => [res.status, Problem.parse(body)])),
  );

  expect(problems.map(([status, problem]) => `${status} ${typeof problem === "object" && problem.code}`)).toEqual([
    "410 invite_revoked",
    "409 invite_accepted",
    "403 invite_email_mismatch",
    "404 not_found",
  ]);
  expect(await membersSeenBy(app, owner.session)).toEqual({
    members: ["Ada:owner:true", "Grace:member:true"],
    invites: ["someone@acme.test:pending"],
  });
});

// fails if: an invite whose email did not go out does not give the Owner the link to share, on invite and on resend
it("when the email is not sent, inviting and resending answer with the invite link for the Owner to share", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOf(app, deps, ada, "Acme");

  deps.mailer.failNext(new Error("provider down"));
  const invited = await expectJson(
    await send(app, owner.session, "POST", "/invites", { email: grace.email }),
    201,
    InviteSentResponse,
  );
  deps.mailer.failNext(new Error("provider down"));
  const resent = await expectJson(
    await send(app, owner.session, "POST", `/invites/${invited.invite.id}/resend`),
    200,
    InviteSentResponse,
  );

  expect({ emailSent: invited.emailSent, link: invited.link }).toEqual({
    emailSent: false,
    link: expect.stringMatching(/^http:\/\/web\.test\/invite#token=[A-Za-z0-9_-]{43}$/),
  });
  expect(resent.link).toMatch(/^http:\/\/web\.test\/invite#token=[A-Za-z0-9_-]{43}$/);
  const session = await signIn(deps, "google", grace);
  const token = new URL(resent.link ?? "").hash.replace(/^#token=/, "");
  await expectJson(await send(app, session, "POST", "/invites/accept", { token }), 200, WorkspaceResponse);
});
