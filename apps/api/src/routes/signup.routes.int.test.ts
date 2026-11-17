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
  expect((await meOf(app, session)).signUp).toEqual({ status: "allowed", waitlisted: false });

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
  expect((await meOf(app, session)).signUp).toEqual({ status: "signup_invite_required", waitlisted: true });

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
