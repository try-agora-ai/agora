import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinWorkspace } from "../../testing/join-workspace.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { createWorkspaceWithDefaultRoom, entryAccess } from "../library/index.ts";
import { acceptInviteIntoDefaultRoom, removeFromWorkspace } from "../rooms/index.ts";
import { viewInvite } from "./accept-invite.ts";
import { invitePerson } from "./invite-person.ts";
import { listMembers } from "./list-members.ts";
import { resendInvite, revokeInvite } from "./manage-invite.ts";
import { resolveViewer, type Viewer } from "./resolve-viewer.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-01-01T00:00:00.000Z");
const at = (days: number) => ({ now: () => new Date(START + days * DAY) });

/** The token in the link of the last invite email to `email`. */
const tokenSentTo = (deps: TestDeps, email: string) =>
  new URL(deps.mailer.lastLinkTo(email)).hash.replace(/^#token=/, "");

async function viewerOf(deps: TestDeps, headers: Headers): Promise<Viewer> {
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");
  return viewer;
}

async function invited(deps: TestDeps, owner: AuthContext, email = grace.email) {
  const result = await invitePerson(deps, owner, { email });
  if (!result.ok) throw new Error(result.error.code);
  return { invite: result.value.invite, token: tokenSentTo(deps, email) };
}

async function people(deps: TestDeps, owner: AuthContext) {
  const result = await listMembers(deps, owner);
  if (!result.ok) throw new Error(result.error.code);
  return {
    members: result.value.members.map((member) => `${member.name}:${member.role}:${member.canCreateAgents}`),
    invites: result.value.invites.map((invite) => `${invite.email}:${invite.status}`),
  };
}

// fails if: the invite email does not say who invited and to which workspace, or does not carry a working link
it("an Owner invites an email; it says who invited and to which workspace, with a link to the web", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");

  const result = await invitePerson(deps, owner.auth, { email: "  Grace@Acme.TEST " });

  expect(result.ok && { resent: result.value.resent, emailSent: result.value.emailSent }).toEqual({
    resent: false,
    emailSent: true,
  });
  expect(result.ok && result.value.invite).toEqual({
    id: expect.any(String),
    email: "grace@acme.test",
    status: "pending",
    expiresAt: new Date("2026-01-08T00:00:00.000Z"),
    inviterName: "Ada",
  });
  const [email] = deps.mailer.sent;
  expect(email).toEqual({
    kind: "invite",
    to: "grace@acme.test",
    subject: "Ada invited you to Acme on Ágora",
    text: expect.stringContaining("Ada invited you to join the workspace Acme on Ágora."),
  });
  expect(deps.mailer.lastLinkTo("grace@acme.test")).toMatch(/^http:\/\/web\.test\/invite#token=[A-Za-z0-9_-]{43}$/);
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true"], invites: ["grace@acme.test:pending"] });
});

// fails if: the token reaches a log or is stored as it is
it("the invite token is stored only as a hash and appears in no log line", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth);
  await acceptInviteIntoDefaultRoom(
    deps,
    await viewerOf(deps, await signIn(deps, "google", grace)),
    token,
    entryAccess,
  );

  const { rows } = await testWorker().db.$client.query("select * from invite");
  expect(JSON.stringify(rows)).not.toContain(token);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(token);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("grace@acme.test");
});

// fails if: the invited person joins without confirming, or does not join as a member after confirming
it("the invited person sees the workspace and who invited, and joins as a member only on Join workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada, "Acme");
  const { token } = await invited(deps, owner.auth);
  const headers = await signIn(deps, "google", grace);

  const seen = await viewInvite(deps, await viewerOf(deps, headers), token);
  expect(seen).toEqual({ ok: true, value: { workspaceName: "Acme", inviterName: "Ada", nameRequired: false } });
  expect((await viewerOf(deps, headers)).auth).toBeNull();
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true"], invites: ["grace@acme.test:pending"] });

  const joined = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, headers), token, entryAccess);

  expect(joined).toEqual({ ok: true, value: { id: owner.auth.workspaceId, name: "Acme", slug: expect.any(String) } });
  expect((await viewerOf(deps, headers)).auth).toEqual({
    userId: expect.any(String),
    workspaceId: owner.auth.workspaceId,
    role: "member",
  });
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true", "Grace:member:false"], invites: [] });
  expect(deps.logger.lines.filter((line) => line.msg === "audit").map((line) => line.action)).toEqual([
    "invite.created",
    "invite.accepted",
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "invite accepted")).toHaveLength(1);
});

// fails if: an accepted, revoked or expired invite still adds someone, or the reason is not told apart
it("an accepted, a revoked and an expired invite add nobody, each with its own reason", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const accepted = await invited(deps, owner.auth, grace.email);
  await acceptInviteIntoDefaultRoom(
    deps,
    await viewerOf(deps, await signIn(deps, "google", grace)),
    accepted.token,
    entryAccess,
  );
  const revoked = await invited(deps, owner.auth, "rev@acme.test");
  expect(await revokeInvite(deps, owner.auth, { inviteId: revoked.invite.id })).toEqual({ ok: true, value: null });
  const expired = await invited(deps, owner.auth, "late@acme.test");
  const graceAgain = await viewerOf(deps, await signIn(deps, "google", grace));
  const rev = await viewerOf(
    deps,
    await signIn(deps, "google", { subject: "g-rev", email: "rev@acme.test", name: "R" }),
  );
  const late = await viewerOf(
    deps,
    await signIn(deps, "google", { subject: "g-late", email: "late@acme.test", name: "L" }),
  );
  // Created after the logins: each makeTestDeps installs its own fake Google.
  const later = makeTestDeps({ clock: at(7) });

  expect(await acceptInviteIntoDefaultRoom(deps, graceAgain, accepted.token, entryAccess)).toEqual({
    ok: false,
    error: { code: "invite_accepted" },
  });
  expect(await viewInvite(deps, rev, revoked.token)).toEqual({ ok: false, error: { code: "invite_revoked" } });
  expect(await acceptInviteIntoDefaultRoom(deps, rev, revoked.token, entryAccess)).toEqual({
    ok: false,
    error: { code: "invite_revoked" },
  });
  expect(await acceptInviteIntoDefaultRoom(later, late, expired.token, entryAccess)).toEqual({
    ok: false,
    error: { code: "invite_expired" },
  });
  expect(await people(later, owner.auth)).toEqual({
    members: ["Ada:owner:true", "Grace:member:false"],
    invites: ["late@acme.test:expired"],
  });
});

// fails if: a person signed in with another address joins through someone else's invite
it("signing in with another email adds nobody and says the invite is for another address", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth, grace.email);
  const other = await viewerOf(deps, await signIn(deps, "google", { subject: "g-x", email: "x@acme.test", name: "X" }));

  expect(await viewInvite(deps, other, token)).toEqual({ ok: false, error: { code: "invite_email_mismatch" } });
  expect(await acceptInviteIntoDefaultRoom(deps, other, token, entryAccess)).toEqual({
    ok: false,
    error: { code: "invite_email_mismatch" },
  });
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true"], invites: ["grace@acme.test:pending"] });
});

// fails if: an address the provider did not confirm can take an invite meant for its real owner
it("a Microsoft session without a confirmed email cannot join; it is told to confirm the address", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth, grace.email);
  const unconfirmed = await viewerOf(deps, await signIn(deps, "microsoft", grace));

  expect(unconfirmed.user.emailVerified).toBe(false);
  expect(await acceptInviteIntoDefaultRoom(deps, unconfirmed, token, entryAccess)).toEqual({
    ok: false,
    error: { code: "email_unverified" },
  });
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true"], invites: ["grace@acme.test:pending"] });
});

// fails if: a person who already belongs to a workspace joins a second one (#9 keeps one per person)
it("a person who already has a workspace cannot join another one", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth, linus.email);
  const other = await ownerOfNewWorkspace(deps, linus, "Globex");

  const result = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, other.headers), token, entryAccess);

  expect(result).toEqual({ ok: false, error: { code: "already_in_workspace" } });
});

// fails if: the kept row of a removed person makes inviting them back, or their joining, fail
it("a person removed from the workspace can be invited again and joins back as a member", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });

  const invitedBack = await invitePerson(deps, owner.auth, { email: grace.email });
  expect(invitedBack.ok).toBe(true);
  const headers = await signIn(deps, "google", grace);
  const joined = await acceptInviteIntoDefaultRoom(
    deps,
    await viewerOf(deps, headers),
    tokenSentTo(deps, grace.email),
    entryAccess,
  );

  expect(joined.ok).toBe(true);
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true", "Grace:member:false"], invites: [] });
});

// fails if: a person who joined the workspace after opening the invite uses it again, joining nothing and leaving
// the invite accepted
it("a person who joined the workspace since opening the invite gets already_in_workspace; the invite stays pending", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth);
  const headers = await signIn(deps, "google", grace);
  const openedBeforeJoining = await viewerOf(deps, headers);
  await joinWorkspace(deps, headers, owner.auth.workspaceId, "member");

  const result = await acceptInviteIntoDefaultRoom(deps, openedBeforeJoining, token, entryAccess);

  expect(result).toEqual({ ok: false, error: { code: "already_in_workspace" } });
  expect(await people(deps, owner.auth)).toEqual({
    members: ["Ada:owner:true", "Grace:member:false"],
    invites: ["grace@acme.test:pending"],
  });
});

// fails if: the workspace a person was removed from still counts as theirs, so they cannot create one
it("a person removed from a workspace can create one of their own", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  await removeFromWorkspace(deps, owner.auth, { userId: member.auth.userId });
  const headers = await signIn(deps, "google", grace);

  const creating = createWorkspaceWithDefaultRoom(deps, await viewerOf(deps, headers), { name: "Grace Labs" });

  await expect(creating).resolves.toEqual({
    ok: true,
    value: { id: expect.any(String), name: "Grace Labs", slug: expect.any(String) },
  });
  expect((await viewerOf(deps, headers)).auth).toEqual({
    userId: member.auth.userId,
    workspaceId: expect.not.stringMatching(owner.auth.workspaceId),
    role: "owner",
  });
});

// fails if: inviting a person of the workspace creates an invite, or inviting again creates a second invite
it("inviting a person of the workspace is refused; inviting a pending email again renews the same invite", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.auth.workspaceId, grace, "member");
  const first = await invited(deps, owner.auth, "new@acme.test");
  const newcomer = await viewerOf(
    deps,
    await signIn(deps, "google", { subject: "g-n", email: "new@acme.test", name: "N" }),
  );
  const later = makeTestDeps({ clock: at(3) });

  const member = await invitePerson(deps, owner.auth, { email: "GRACE@acme.test" });
  const again = await invitePerson(later, owner.auth, { email: "new@acme.test" });

  expect(member).toEqual({ ok: false, error: { code: "already_a_member" } });
  expect(again.ok && again.value.resent).toBe(true);
  expect(again.ok && again.value.invite.id).toBe(first.invite.id);
  expect(again.ok && again.value.invite.expiresAt).toEqual(new Date("2026-01-11T00:00:00.000Z"));
  expect(await people(deps, owner.auth)).toEqual({
    members: ["Ada:owner:true", "Grace:member:false"],
    invites: ["new@acme.test:pending"],
  });
  // The new email carries a new token; the old link stops working.
  expect(await viewInvite(later, newcomer, first.token)).toEqual({ ok: false, error: { code: "invite_not_found" } });
  expect(await viewInvite(later, newcomer, tokenSentTo(later, "new@acme.test"))).toEqual({
    ok: true,
    value: { workspaceName: "Acme", inviterName: "Ada", nameRequired: false },
  });
});

// fails if: resending does not renew the 7 days, or an expired invite cannot be resent
it("resending an expired invite renews 7 days and sends a link that works", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { invite } = await invited(deps, owner.auth, grace.email);
  const invitee = await viewerOf(deps, await signIn(deps, "google", grace));
  const later = makeTestDeps({ clock: at(10) });

  const resent = await resendInvite(later, owner.auth, { inviteId: invite.id });

  expect(resent.ok && resent.value.invite.expiresAt).toEqual(new Date("2026-01-18T00:00:00.000Z"));
  expect(resent.ok && resent.value.invite.status).toBe("pending");
  const joined = await acceptInviteIntoDefaultRoom(later, invitee, tokenSentTo(later, grace.email), entryAccess);
  expect(joined.ok).toBe(true);
  expect(await resendInvite(later, owner.auth, { inviteId: invite.id })).toEqual({
    ok: false,
    error: { code: "invite_not_pending" },
  });
});

// fails if: a member manages invites, or an Owner of another workspace reaches this workspace's invites
it("a member gets forbidden; an Owner of another workspace gets invite_not_found and changes nothing", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");
  const { invite } = await invited(deps, owner.auth, "new@acme.test");

  expect(await invitePerson(deps, member.auth, { email: "x@acme.test" })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await resendInvite(deps, member.auth, { inviteId: invite.id })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await revokeInvite(deps, member.auth, { inviteId: invite.id })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await listMembers(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await resendInvite(deps, outsider.auth, { inviteId: invite.id })).toEqual({
    ok: false,
    error: { code: "invite_not_found" },
  });
  expect(await revokeInvite(deps, outsider.auth, { inviteId: invite.id })).toEqual({
    ok: false,
    error: { code: "invite_not_found" },
  });
  expect(await people(deps, outsider.auth)).toEqual({ members: ["Linus:owner:true"], invites: [] });
  expect(await people(deps, owner.auth)).toEqual({
    members: ["Ada:owner:true", "Grace:member:false"],
    invites: ["new@acme.test:pending"],
  });
});

// fails if: a provider failure loses the invite or is not counted
it("when the email provider fails, the invite stays pending, emailSent is false and the failure is logged", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  deps.mailer.failNext(new Error("provider down"));

  const result = await invitePerson(deps, owner.auth, { email: grace.email });

  expect(result.ok && result.value.emailSent).toBe(false);
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true"], invites: ["grace@acme.test:pending"] });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ level: "error", msg: "email send failed", kind: "invite" }),
  );
  expect(deps.logger.lines.filter((line) => line.msg === "invite email sent")).toEqual([]);
});

// fails if: an invite whose email did not go out leaves the Owner with no way to share the link, or a sent one
// hands the link back
it("an invite whose email was not sent hands its working link back to the Owner; a sent one does not", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const sent = await invitePerson(deps, owner.auth, { email: "other@acme.test" });
  deps.mailer.failNext(new Error("provider down"));

  const notSent = await invitePerson(deps, owner.auth, { email: grace.email });
  if (!notSent.ok || !sent.ok) throw new Error("the invites were refused");
  deps.mailer.failNext(new Error("provider down"));
  const resent = await resendInvite(deps, owner.auth, { inviteId: notSent.value.invite.id });

  expect(sent.value.link).toBeNull();
  expect(notSent.value.link).toMatch(/^http:\/\/web\.test\/invite#token=[A-Za-z0-9_-]{43}$/);
  expect(resent.ok && resent.value.link).toMatch(/^http:\/\/web\.test\/invite#token=[A-Za-z0-9_-]{43}$/);
  expect(resent.ok && resent.value.link).not.toBe(notSent.value.link);
  const session = await signIn(deps, "google", grace);
  const token = new URL(resent.ok ? (resent.value.link ?? "") : "").hash.replace(/^#token=/, "");
  const joined = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, session), token, entryAccess);
  expect(joined.ok && joined.value.name).toBe("Acme");
});

/**
 * Runs `accepts` while another connection holds every invite row, and lets go only once Postgres reports two
 * backends of this database waiting for a lock: the two acceptances are inside their transactions at the same
 * time, whatever the scheduler does.
 */
async function racingWhileInvitesHeld<T>(accepts: Array<() => Promise<T>>): Promise<T[]> {
  const holder = await testWorker().db.$client.connect();
  try {
    await holder.query("begin");
    await holder.query("select id from invite for update");
    const results = Promise.all(accepts.map((accept) => accept()));
    for (let checks = 0; ; checks += 1) {
      // Outside the holder's transaction: inside it, pg_stat_activity is read once and kept.
      const { rows } = await testWorker().db.$client.query(
        "select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      if (rows[0].waiting >= 2) break;
      if (checks > 1000) throw new Error("the acceptances never waited for a lock");
    }
    await holder.query("commit");
    return await results;
  } finally {
    holder.release();
  }
}

// fails if: the acceptance does not lock the invite, so the same link used twice at once is not refused as used
it("the same invite accepted twice at once joins once; the other gets invite_accepted", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { token } = await invited(deps, owner.auth);
  const graceViewer = await viewerOf(deps, await signIn(deps, "google", grace));

  const results = await racingWhileInvitesHeld([
    () => acceptInviteIntoDefaultRoom(deps, graceViewer, token, entryAccess),
    () => acceptInviteIntoDefaultRoom(deps, graceViewer, token, entryAccess),
  ]);

  expect(results.map((result) => (result.ok ? "joined" : result.error.code)).sort()).toEqual([
    "invite_accepted",
    "joined",
  ]);
  expect(await people(deps, owner.auth)).toEqual({ members: ["Ada:owner:true", "Grace:member:false"], invites: [] });
});

// fails if: two invites of different workspaces accepted at once by the same person end in a database error (a
// 500) instead of the refusal for a person who already belongs to a workspace (#9)
it("two invites from two workspaces accepted at once: one joins, the other gets already_in_workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const fromAcme = await invited(deps, acme.auth);
  const fromGlobex = await invited(deps, globex.auth);
  const graceViewer = await viewerOf(deps, await signIn(deps, "google", grace));

  const results = await racingWhileInvitesHeld([
    () => acceptInviteIntoDefaultRoom(deps, graceViewer, fromAcme.token, entryAccess),
    () => acceptInviteIntoDefaultRoom(deps, graceViewer, fromGlobex.token, entryAccess),
  ]);

  expect(results.map((result) => (result.ok ? "joined" : result.error.code)).sort()).toEqual([
    "already_in_workspace",
    "joined",
  ]);
});
