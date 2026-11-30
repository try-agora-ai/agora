import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { signIn } from "../../testing/sign-in.ts";
import { invitePerson, resolveViewer, signUpStateOf, type Viewer } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { listRooms } from "../rooms/index.ts";
import { createWorkspaceWithOnboarding } from "./onboarding.ts";
import { joinInvitedWorkspace } from "./sign-up-entry.ts";

// #1413 (ADR-0173): the entry of a person without a workspace with open sign-up: their own workspace on the Trial, or
// the workspace that invited them.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const nora = { subject: "google-nora", email: "nora@newcomer.test", name: "Nora" };
const otto = { subject: "google-otto", email: "otto@elsewhere.test", name: "Otto" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** A person signed in for the first time, without a workspace, as the API reads them. */
async function newcomer(deps: TestDeps, account: typeof ada): Promise<{ viewer: Viewer; headers: Headers }> {
  const headers = await signIn(deps, "google", account);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("the newcomer has no session");
  return { viewer, headers };
}

/** The workspace the person acts in now, read again from their session. */
async function workspaceOf(deps: TestDeps, headers: Headers) {
  return (await resolveViewer(deps, headers))?.auth?.workspaceId ?? null;
}

const create = async (deps: TestDeps, viewer: Viewer, clientIp?: string) => {
  const created = await createWorkspaceWithOnboarding(deps, viewer, { name: "Mine" }, { clientIp });
  return created.ok ? "created" : created.error.code;
};

async function invite(deps: TestDeps, owner: AuthContext, email: string) {
  const invited = await invitePerson(deps, owner, { email });
  if (!invited.ok) throw new Error(invited.error.code);
}

// fails if: a person with no invite cannot create their own workspace with open sign-up, or is offered one to join
it("a newcomer with no invite creates their own workspace", async () => {
  const deps = makeTestDeps();
  const { viewer, headers } = await newcomer(deps, nora);

  expect(await signUpStateOf(deps, viewer)).toEqual({ status: "allowed", waitlisted: false, invitedTo: [] });
  expect(await create(deps, viewer)).toBe("created");
  expect(await workspaceOf(deps, headers)).not.toBeNull();
});

// fails if: an invited person is let create a workspace of their own instead of joining, or does not land in the one
// that invited them with its default Room
it("an invited person joins the workspace that invited them, and creates none", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  await invite(deps, acme.auth, otto.email);
  const { viewer, headers } = await newcomer(deps, otto);

  expect(await signUpStateOf(deps, viewer)).toEqual({
    status: "workspace_invite_pending",
    waitlisted: false,
    invitedTo: [{ inviteId: expect.any(String), workspaceId: acme.auth.workspaceId, workspaceName: "Acme" }],
  });
  expect(await create(deps, viewer)).toBe("workspace_invite_pending");

  const joined = await joinInvitedWorkspace(deps, viewer, { workspaceId: acme.auth.workspaceId }, entryAccess);

  expect(joined.ok && joined.value.name).toBe("Acme");
  expect(await workspaceOf(deps, headers)).toBe(acme.auth.workspaceId);
  const member: AuthContext = { userId: viewer.user.id, workspaceId: acme.auth.workspaceId, role: "member" };
  expect((await listRooms(deps, member)).map((room) => room.name)).toContain("General");
});

// fails if: an invite used by joining still offers the workspace, or can be used again
it("an invite used by joining is used once", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  await invite(deps, acme.auth, otto.email);
  const { viewer } = await newcomer(deps, otto);

  const [first, second] = await Promise.all([
    joinInvitedWorkspace(deps, viewer, { workspaceId: acme.auth.workspaceId }, entryAccess),
    joinInvitedWorkspace(deps, viewer, { workspaceId: acme.auth.workspaceId }, entryAccess),
  ]);

  // Either order: one joins, the other finds the invite used.
  expect([first.ok, second.ok].sort()).toEqual([false, true]);
  expect([first, second].find((each) => !each.ok)).toEqual({ ok: false, error: { code: "workspace_not_found" } });
  expect((await signUpStateOf(deps, viewer)).invitedTo).toEqual([]);
});

// fails if: an unconfirmed address joins by an invite or creates a workspace with open sign-up
it("an unconfirmed address may neither join by an invite nor create", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  await invite(deps, acme.auth, otto.email);
  const { viewer } = await newcomer(deps, otto);
  const unconfirmed: Viewer = { ...viewer, user: { ...viewer.user, emailVerified: false } };

  expect((await signUpStateOf(deps, unconfirmed)).status).toBe("email_unverified");
  expect(await joinInvitedWorkspace(deps, unconfirmed, { workspaceId: acme.auth.workspaceId }, entryAccess)).toEqual({
    ok: false,
    error: { code: "email_unverified" },
  });
});

// fails if: a person joins a workspace that did not invite them, or learns it exists by a different answer (two
// workspaces)
it("a workspace that did not invite the person answers as not found", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await invite(deps, acme.auth, otto.email);
  const { viewer, headers } = await newcomer(deps, otto);

  expect((await signUpStateOf(deps, viewer)).invitedTo.map((each) => each.workspaceName)).toEqual(["Acme"]);
  expect(await joinInvitedWorkspace(deps, viewer, { workspaceId: globex.auth.workspaceId }, entryAccess)).toEqual({
    ok: false,
    error: { code: "workspace_not_found" },
  });
  expect(await workspaceOf(deps, headers)).toBeNull();
});

/** Takes the person out of their workspace (setup: as a removal leaves the row), so they come back without one. */
async function leaveWorkspace(deps: TestDeps, viewer: Viewer, headers: Headers, workspaceId: string) {
  // The database keeps one Owner in a workspace: another is put in first.
  await deps.db.$client.query(
    "insert into workspace_member (id, workspace_id, user_id, role) select gen_random_uuid(), $1, id, 'owner' from \"user\" where email = $2",
    [workspaceId, ada.email],
  );
  await deps.db.$client.query("update workspace_member set status = 'removed', removed_at = now() where user_id = $1", [
    viewer.user.id,
  ]);
  const again = await resolveViewer(deps, headers);
  if (!again || again.auth) throw new Error("the person still acts in a workspace");
  return again;
}

// fails if: an address takes a second Trial by creating another workspace after leaving its first
it("an address that already took a Trial is refused a second workspace", async () => {
  const deps = makeTestDeps();
  await signIn(deps, "google", ada);
  const { viewer, headers } = await newcomer(deps, nora);
  expect(await create(deps, viewer)).toBe("created");
  const again = await leaveWorkspace(deps, viewer, headers, (await workspaceOf(deps, headers)) ?? "");

  expect((await signUpStateOf(deps, again)).status).toBe("trial_already_used");
  expect(await create(deps, again)).toBe("trial_already_used");
});

// fails if: two spellings of one mailbox take two Trials when they create at the same time; the unique claim, not the
// check before it, decides
it("two spellings of one mailbox creating at once take one Trial", async () => {
  const deps = makeTestDeps();
  const first = await newcomer(deps, { subject: "google-n1", email: "nora+one@newcomer.test", name: "Nora" });
  const second = await newcomer(deps, { subject: "google-n2", email: "nora+two@newcomer.test", name: "Nora" });

  const outcomes = await Promise.all([create(deps, first.viewer), create(deps, second.viewer)]);

  expect(outcomes.sort()).toEqual(["created", "trial_already_used"]);
});

// fails if: one network address creates more workspaces a day than the limit, or the limit of one address stops another
it("one network address creates at most its daily limit; another address is not held", async () => {
  const deps = makeTestDeps({ signUpLimits: { perIpPerDay: 1, perDay: 1000 } });
  const first = await newcomer(deps, nora);
  const second = await newcomer(deps, otto);
  const third = await newcomer(deps, linus);

  expect(await create(deps, first.viewer, "203.0.113.7")).toBe("created");
  expect(await create(deps, second.viewer, "203.0.113.7")).toBe("signup_rate_limited");
  expect(await create(deps, third.viewer, "198.51.100.4")).toBe("created");
  expect(await workspaceOf(deps, second.headers)).toBeNull();
});

// fails if: open sign-up creates more Trials a day than the budget, whatever the addresses
it("the daily budget of new Trials holds across addresses", async () => {
  const deps = makeTestDeps({ signUpLimits: { perIpPerDay: 5, perDay: 1 } });
  const first = await newcomer(deps, nora);
  const second = await newcomer(deps, otto);

  expect(await create(deps, first.viewer, "203.0.113.7")).toBe("created");
  expect(await create(deps, second.viewer, "198.51.100.4")).toBe("signup_budget_exhausted");
});

// fails if: the limits of open sign-up hold back sign-up by invitation, where the operator's invite is the gate
it("the limits of open sign-up do not apply to sign-up by invitation", async () => {
  const deps = makeTestDeps({ signUp: "invite", signUpLimits: { perIpPerDay: 0, perDay: 0 } });
  const { viewer } = await newcomer(deps, nora);

  expect(await create(deps, viewer, "203.0.113.7")).toBe("signup_invite_required");
});

// fails if: the workspaces that invited an address are shown before the provider confirmed it is the person's, or not
// shown once it did (review of #1413)
it("the invites to an address are shown only once it is confirmed", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  await invite(deps, acme.auth, otto.email);
  const { viewer } = await newcomer(deps, otto);
  const unconfirmed: Viewer = { ...viewer, user: { ...viewer.user, emailVerified: false } };

  expect(await signUpStateOf(deps, unconfirmed)).toEqual({
    status: "email_unverified",
    waitlisted: false,
    invitedTo: [],
  });
  expect((await signUpStateOf(deps, viewer)).invitedTo.map((each) => each.workspaceName)).toEqual(["Acme"]);
});

// fails if: an attempt refused by sign-up spends the daily budget of new Trials, so the next person who may create one
// is refused with no Trial given (review of #1413)
it("an attempt refused by sign-up does not spend the daily budget", async () => {
  const deps = makeTestDeps({ signUpLimits: { perIpPerDay: 5, perDay: 1 } });
  const acme = await ownerOfNewWorkspace(deps, ada);
  await invite(deps, acme.auth, otto.email);
  const invited = await newcomer(deps, otto);
  const eligible = await newcomer(deps, nora);

  expect(await create(deps, invited.viewer, "203.0.113.7")).toBe("workspace_invite_pending");
  expect(await create(deps, eligible.viewer, "198.51.100.4")).toBe("created");
});

// fails if: the creation that loses the race for a mailbox's Trial spends a place of the daily budget, so a third person
// who may create one is refused with one Trial given out of two (second review of #1413)
it("only Trials given count in the daily budget, also after a race for one mailbox", async () => {
  const deps = makeTestDeps({ signUpLimits: { perIpPerDay: 5, perDay: 2 } });
  const first = await newcomer(deps, { subject: "google-n1", email: "nora+one@newcomer.test", name: "Nora" });
  const second = await newcomer(deps, { subject: "google-n2", email: "nora+two@newcomer.test", name: "Nora" });
  const third = await newcomer(deps, otto);

  const raced = await Promise.all([create(deps, first.viewer), create(deps, second.viewer)]);
  expect(raced.sort()).toEqual(["created", "trial_already_used"]);

  expect(await create(deps, third.viewer)).toBe("created");
});

// fails if: the daily budget lets more Trials through than its limit when the creations come at once
it("creations at once never give more Trials than the daily budget", async () => {
  const deps = makeTestDeps({ signUpLimits: { perIpPerDay: 5, perDay: 1 } });
  const people = await Promise.all([newcomer(deps, nora), newcomer(deps, otto), newcomer(deps, linus)]);

  const outcomes = await Promise.all(people.map((each) => create(deps, each.viewer)));

  expect(outcomes.sort()).toEqual(["created", "signup_budget_exhausted", "signup_budget_exhausted"]);
});
