import { InviteSentResponse, MeResponse, Problem, WaitlistResponse, WorkspaceResponse } from "@agora/contracts";
import { issueSignupInvite, revokeSignupInvite } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1074 (ADR-0127): sign-up by invitation, through the routes the web calls.

type App = ReturnType<typeof createApp>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const meOf = async (app: App, session: Headers) =>
  expectJson(await app.request("/me", { headers: session }), 200, MeResponse);

const byInvitation = () => {
  const deps = makeTestDeps({ signUp: "invite" });
  return { deps, app: createApp(deps) };
};

// fails if: the API creates a workspace for a person without a sign-up invite, or the web cannot tell why (#1074)
it("without a sign-up invite, POST /workspaces answers 403 and /me says an invite is required", async () => {
  const { deps, app } = byInvitation();
  const session = await signIn(deps, "google", ada);

  const res = await send(app, session, "POST", "/workspaces", { name: "Acme" });

  expect(await expectJson(res, 403, Problem)).toMatchObject({
    code: "signup_invite_required",
    title: "Agora is invite-only for now",
  });
  expect(await meOf(app, session)).toMatchObject({
    workspace: null,
    signUp: { status: "signup_invite_required", waitlisted: false },
  });
});

// fails if: a sign-up invite does not let its address create the workspace through the API (#1074)
it("with a sign-up invite, POST /workspaces creates the workspace", async () => {
  const { deps, app } = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const session = await signIn(deps, "google", ada);
  expect((await meOf(app, session)).signUp).toEqual({ status: "allowed", waitlisted: false, invitedTo: [] });

  const created = await expectJson(
    await send(app, session, "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );

  const me = await meOf(app, session);
  expect(me.workspace?.id).toBe(created.id);
  expect(me.signUp).toBeUndefined();
});

// fails if: an expired or revoked sign-up invite is refused without saying which (#1074)
it.each([
  { name: "expired", days: 0, revoke: false, code: "signup_invite_expired", title: "Your invite has expired" },
  { name: "revoked", days: 7, revoke: true, code: "signup_invite_revoked", title: "Your invite was withdrawn" },
])("a $name sign-up invite answers 403 $code", async ({ days, revoke, code, title }) => {
  const { deps, app } = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days });
  if (revoke) await revokeSignupInvite(deps, { email: ada.email });
  const session = await signIn(deps, "google", ada);

  const res = await send(app, session, "POST", "/workspaces", { name: "Acme" });

  expect(await expectJson(res, 403, Problem)).toMatchObject({ code, title });
  expect((await meOf(app, session)).signUp?.status).toBe(code);
});

// fails if: the request of a person without a sign-up invite is not kept, or a person with a workspace joins the
// waitlist (#1074)
it("POST /me/waitlist keeps the request once, and refuses a person who has a workspace", async () => {
  const { deps, app } = byInvitation();
  const session = await signIn(deps, "google", ada);

  expect(await expectJson(await send(app, session, "POST", "/me/waitlist"), 200, WaitlistResponse)).toEqual({
    alreadyWaiting: false,
  });
  expect(await expectJson(await send(app, session, "POST", "/me/waitlist"), 200, WaitlistResponse)).toEqual({
    alreadyWaiting: true,
  });
  expect((await meOf(app, session)).signUp).toEqual({
    status: "signup_invite_required",
    waitlisted: true,
    invitedTo: [],
  });

  await issueSignupInvite(deps, { email: grace.email, days: 7 });
  const owner = await signIn(deps, "google", grace);
  await expectJson(await send(app, owner, "POST", "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  const refused = await send(app, owner, "POST", "/me/waitlist");
  expect((await expectJson(refused, 409, Problem)).code).toBe("already_in_workspace");
});

// fails if: a person invited by a member to an existing workspace needs a sign-up invite to join it (#1074)
it("a person invited to an existing workspace joins it without a sign-up invite", async () => {
  const { deps, app } = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const owner = await signIn(deps, "google", ada);
  await expectJson(await send(app, owner, "POST", "/workspaces", { name: "Acme" }), 201, WorkspaceResponse);
  await expectJson(await send(app, owner, "POST", "/invites", { email: grace.email }), 201, InviteSentResponse);
  const session = await signIn(deps, "google", grace);
  const token = new URL(deps.mailer.lastLinkTo(grace.email)).hash.replace(/^#token=/, "");

  const joined = await expectJson(
    await send(app, session, "POST", "/invites/accept", { token }),
    200,
    WorkspaceResponse,
  );

  expect((await meOf(app, session)).workspace?.id).toBe(joined.id);
});

// #1413 (ADR-0173): open sign-up, through the routes the web calls.

const openSignUp = (signUpLimits = { perIpPerDay: 5, perDay: 1000 }) => {
  const deps = makeTestDeps({ signUp: "open", signUpLimits });
  return { deps, app: createApp(deps) };
};

const from = (session: Headers, ip: string) => new Headers([...session, ["x-real-ip", ip]]);

// fails if: open sign-up does not give a newcomer their own workspace, or tells them of an invite they do not have
it("with open sign-up, a newcomer creates their own workspace", async () => {
  const { deps, app } = openSignUp();
  const session = await signIn(deps, "google", ada);
  expect((await meOf(app, session)).signUp).toEqual({ status: "allowed", waitlisted: false, invitedTo: [] });

  const created = await expectJson(
    await send(app, from(session, "203.0.113.7"), "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );

  expect((await meOf(app, session)).workspace?.id).toBe(created.id);
});

// fails if: an invited person can create a workspace of their own instead of joining, cannot join without the link,
// or joins a workspace that did not invite them
it("with open sign-up, an invited person joins the inviting workspace by POST /me/join and creates none", async () => {
  const { deps, app } = openSignUp();
  const owner = await signIn(deps, "google", ada);
  const acme = await expectJson(
    await send(app, owner, "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );
  await expectJson(await send(app, owner, "POST", "/invites", { email: grace.email }), 201, InviteSentResponse);
  const linus = await signIn(deps, "google", { subject: "google-linus", email: "linus@globex.test", name: "Linus" });
  const globex = await expectJson(
    await send(app, linus, "POST", "/workspaces", { name: "Globex" }),
    201,
    WorkspaceResponse,
  );
  const session = await signIn(deps, "google", grace);

  expect((await meOf(app, session)).signUp).toEqual({
    status: "workspace_invite_pending",
    waitlisted: false,
    invitedTo: [{ workspaceId: acme.id, workspaceName: "Acme" }],
  });
  expect(
    await expectJson(await send(app, session, "POST", "/workspaces", { name: "Mine" }), 403, Problem),
  ).toMatchObject({ code: "workspace_invite_pending" });
  expect(
    await expectJson(await send(app, session, "POST", "/me/join", { workspaceId: globex.id }), 404, Problem),
  ).toMatchObject({ code: "not_found" });

  const joined = await expectJson(
    await send(app, session, "POST", "/me/join", { workspaceId: acme.id }),
    200,
    WorkspaceResponse,
  );

  expect(joined).toEqual(acme);
  expect((await meOf(app, session)).workspace).toMatchObject({ id: acme.id, role: "member" });
  expect(
    await expectJson(await send(app, session, "POST", "/me/join", { workspaceId: acme.id }), 409, Problem),
  ).toMatchObject({ code: "already_in_workspace" });
});

// fails if: one network address creates past its daily limit, or the refusal is not one the web can tell apart
it("with open sign-up, a network address past its daily limit gets 429", async () => {
  const { deps, app } = openSignUp({ perIpPerDay: 1, perDay: 1000 });
  const first = await signIn(deps, "google", ada);
  const second = await signIn(deps, "google", grace);
  await expectJson(
    await send(app, from(first, "203.0.113.7"), "POST", "/workspaces", { name: "Acme" }),
    201,
    WorkspaceResponse,
  );

  const res = await send(app, from(second, "203.0.113.7"), "POST", "/workspaces", { name: "Mine" });

  expect(await expectJson(res, 429, Problem)).toMatchObject({ code: "rate_limited" });
  expect((await meOf(app, second)).workspace).toBeNull();
});
