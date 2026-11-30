import { expect, it } from "vitest";
import type { Clock } from "../../platform/clock.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { createWorkspaceWithOnboarding } from "../onboarding/index.ts";
import {
  issueSignupInvite,
  joinWaitlist,
  listSignupInvites,
  listWaitlist,
  revokeSignupInvite,
  signUpStateOf,
} from "./signup-invite.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

const at = (iso: string): Clock => ({ now: () => new Date(iso) });

/** The launch's sign-up, by invitation; the rest of the suite runs with it open. */
const byInvitation = (clock = at("2026-11-17T12:00:00.000Z")) => makeTestDeps({ signUp: "invite", clock });

const personOf = async (deps: TestDeps, account: typeof ada) => {
  const { userId } = await directSignInOf(deps).createPerson(account);
  return { user: { id: userId, name: account.name, email: account.email, emailVerified: true } };
};

const createOf = async (deps: TestDeps, viewer: { user: { id: string } }, name = "Acme") => {
  const created = await createWorkspaceWithOnboarding(deps, viewer, { name });
  return created.ok ? "created" : created.error.code;
};

// fails if: a person without a sign-up invite creates a workspace while sign-up is by invitation (#1074)
it("without a sign-up invite, the workspace is not created", async () => {
  const deps = byInvitation();
  const viewer = await personOf(deps, ada);

  expect(await createOf(deps, viewer)).toBe("signup_invite_required");
  expect(await signUpStateOf(deps, viewer)).toEqual({
    status: "signup_invite_required",
    waitlisted: false,
    invitedTo: [],
  });
});

// fails if: a valid sign-up invite does not let its address create the workspace, or serves a second time (#1074)
it("a sign-up invite lets its address create one workspace, once", async () => {
  const deps = byInvitation();
  await issueSignupInvite(deps, { email: "  ADA@acme.test ", days: 7 });
  const viewer = await personOf(deps, ada);
  expect(await signUpStateOf(deps, viewer)).toEqual({ status: "allowed", waitlisted: false, invitedTo: [] });

  expect(await createOf(deps, viewer)).toBe("created");
  // Used, it no longer lets the address create a workspace: were the person to leave theirs, they would need another.
  expect(await signUpStateOf(deps, viewer)).toEqual({
    status: "signup_invite_required",
    waitlisted: false,
    invitedTo: [],
  });
  expect((await listSignupInvites(deps)).map(({ email, status }) => ({ email, status }))).toEqual([
    { email: "ada@acme.test", status: "used" },
  ]);
});

// fails if: a sign-up invite serves an address other than the one it was issued to (#1074)
it("a sign-up invite does not serve another address", async () => {
  const deps = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const other = await personOf(deps, bea);

  expect(await createOf(deps, other)).toBe("signup_invite_required");
});

// fails if: an expired sign-up invite still creates a workspace, or is refused without saying it expired (#1074)
it("an expired sign-up invite is refused as expired", async () => {
  await issueSignupInvite(byInvitation(at("2026-11-01T12:00:00.000Z")), { email: ada.email, days: 7 });
  const deps = byInvitation(at("2026-11-08T12:00:00.000Z"));
  const viewer = await personOf(deps, ada);

  expect(await createOf(deps, viewer)).toBe("signup_invite_expired");
});

// fails if: a revoked sign-up invite still creates a workspace, or one issued again after it does not (#1074)
it("a revoked sign-up invite is refused as revoked, and a new one works", async () => {
  const deps = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  expect(await revokeSignupInvite(deps, { email: ada.email })).toEqual({ ok: true, value: undefined });
  const viewer = await personOf(deps, ada);

  expect(await createOf(deps, viewer)).toBe("signup_invite_revoked");

  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  expect(await createOf(deps, viewer)).toBe("created");
});

// fails if: revoking an address with no pending sign-up invite pretends to have done something (#1074)
it("revoking an address without a pending sign-up invite says there was none", async () => {
  const deps = byInvitation();

  expect(await revokeSignupInvite(deps, { email: ada.email })).toEqual({
    ok: false,
    error: { code: "signup_invite_not_found" },
  });
});

// fails if: the sign-up invite does not reach the address it was issued to (#1074)
it("issuing a sign-up invite emails the address, and issuing it again renews the same invite", async () => {
  const deps = byInvitation();

  const first = await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const again = await issueSignupInvite(deps, { email: ada.email, days: 14 });

  expect(first).toMatchObject({ renewed: false, emailSent: true });
  expect(again).toMatchObject({ renewed: true, emailSent: true });
  expect(again.invite.id).toBe(first.invite.id);
  expect(again.invite.expiresAt).toEqual(new Date("2026-12-01T12:00:00.000Z"));
  expect(deps.mailer.sent.map(({ kind, to }) => ({ kind, to }))).toEqual([
    { kind: "signup_invite", to: "ada@acme.test" },
    { kind: "signup_invite", to: "ada@acme.test" },
  ]);
});

// fails if: with sign-up open, a person needs a sign-up invite to create a workspace (#1074)
it("with sign-up open, anyone signed in creates a workspace", async () => {
  const deps = makeTestDeps({ signUp: "open" });
  const viewer = await personOf(deps, ada);
  expect(await signUpStateOf(deps, viewer)).toEqual({ status: "allowed", waitlisted: false, invitedTo: [] });

  expect(await createOf(deps, viewer)).toBe("created");
});

// fails if: the request of a person without a sign-up invite is not kept for the operator, or is kept twice (#1074)
it("a person without a sign-up invite joins the waitlist once", async () => {
  const deps = byInvitation();
  const viewer = { ...(await personOf(deps, ada)), auth: null };

  expect(await joinWaitlist(deps, viewer)).toEqual({ ok: true, value: { alreadyWaiting: false } });
  expect(await joinWaitlist(deps, viewer)).toEqual({ ok: true, value: { alreadyWaiting: true } });

  expect(await signUpStateOf(deps, viewer)).toEqual({
    status: "signup_invite_required",
    waitlisted: true,
    invitedTo: [],
  });
  expect((await listWaitlist(deps)).map(({ email, name }) => ({ email, name }))).toEqual([
    { email: "ada@acme.test", name: "Ada" },
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "waitlist joined")).toHaveLength(1);
});

// fails if: simultaneous creations with one sign-up invite make more than one workspace, or use it more than once
// (#1074)
it("five simultaneous creations with one sign-up invite make one workspace", async () => {
  const deps = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const viewer = await personOf(deps, ada);

  const outcomes = await Promise.all(Array.from({ length: 5 }, (_, i) => createOf(deps, viewer, `Acme ${i}`)));

  expect(outcomes.filter((outcome) => outcome === "created")).toHaveLength(1);
  expect((await listSignupInvites(deps)).map(({ status }) => status)).toEqual(["used"]);
  const { rows } = await deps.db.$client.query<{ count: string }>(
    "select count(*) from workspace_member where user_id = $1",
    [viewer.user.id],
  );
  expect(rows[0]?.count).toBe("1");
});

// fails if: a used sign-up invite lets another account that signs in with the same address create a workspace
// (#1074)
it("a used sign-up invite refuses another account with the same address", async () => {
  const deps = byInvitation();
  await issueSignupInvite(deps, { email: ada.email, days: 7 });
  const first = await personOf(deps, ada);
  expect(await createOf(deps, first)).toBe("created");
  // The first account moved to another address; a new account takes the invited one.
  await deps.db.$client.query(`update "user" set email = 'ada@elsewhere.test' where id = $1`, [first.user.id]);
  const second = await personOf(deps, { subject: "google-ada-2", email: ada.email, name: "Ada Again" });

  expect(await createOf(deps, second)).toBe("signup_invite_required");
});
