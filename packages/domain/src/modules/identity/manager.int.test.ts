import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { changeWorkspaceRole } from "../library/index.ts";
import { createRoom, getRoom, listRoomEvents, removeFromWorkspace } from "../rooms/index.ts";
import { getCreditUsage, getWorkspaceUsage } from "../runs/index.ts";
import { invitePerson } from "./invite-person.ts";
import { listMembers } from "./list-members.ts";
import { resendInvite, revokeInvite } from "./manage-invite.ts";
import { setAgentPermission } from "./set-agent-permission.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const mia = { subject: "google-mia", email: "mia@acme.test", name: "Mia" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const max = { subject: "google-max", email: "max@acme.test", name: "Max" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** #952: Ada owns Acme, Mia is its Manager and Grace a member. */
async function acme(deps: TestDeps) {
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const manager = (await personIn(deps, owner.workspaceId, mia, "manager")).auth;
  const member = (await personIn(deps, owner.workspaceId, grace, "member")).auth;
  return { owner, manager, member };
}

const peopleSeenBy = async (deps: TestDeps, auth: AuthContext) => {
  const listed = await listMembers(deps, auth);
  return listed.ok ? listed.value.members.map((person) => `${person.name}:${person.role}`) : listed.error.code;
};

// fails if: a Manager is refused People, an invite, its resend or its revoke (#952)
it("a Manager sees People and invites, resends and revokes an invite", async () => {
  const deps = makeTestDeps();
  const { manager } = await acme(deps);

  expect(await peopleSeenBy(deps, manager)).toEqual(["Ada:owner", "Mia:manager", "Grace:member"]);
  const invited = await invitePerson(deps, manager, { email: "max@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  expect(invited.value.invite.inviterName).toBe("Mia");
  expect((await resendInvite(deps, manager, { inviteId: invited.value.invite.id })).ok).toBe(true);
  expect(await revokeInvite(deps, manager, { inviteId: invited.value.invite.id })).toEqual({ ok: true, value: null });
});

// fails if: a Manager cannot take a member out of the workspace (#952)
it("a Manager removes a member", async () => {
  const deps = makeTestDeps();
  const { owner, manager, member } = await acme(deps);

  expect(await removeFromWorkspace(deps, manager, { userId: member.userId })).toEqual({ ok: true, value: null });

  expect(await peopleSeenBy(deps, owner)).toEqual(["Ada:owner", "Mia:manager"]);
});

// fails if: a Manager removes an Owner or another Manager, or the refusal still takes them out (#952)
it.each(["owner", "manager"] as const)(
  "a Manager trying to remove a %s is refused, and nobody leaves",
  async (role) => {
    const deps = makeTestDeps();
    const { owner, manager } = await acme(deps);
    const target = (await personIn(deps, owner.workspaceId, max, role)).auth;

    expect(await removeFromWorkspace(deps, manager, { userId: target.userId })).toEqual({
      ok: false,
      error: { code: "forbidden" },
    });

    expect(await peopleSeenBy(deps, owner)).toEqual(["Ada:owner", "Mia:manager", "Grace:member", `Max:${role}`]);
  },
);

// fails if: a Manager assigns a role (promoting, demoting an Owner, naming a Manager) or allows creating agents (#952)
it("a Manager is refused every change of role and the permission to create agents", async () => {
  const deps = makeTestDeps();
  const { owner, manager, member } = await acme(deps);
  const forbidden = { ok: false, error: { code: "forbidden" } };

  expect(await changeWorkspaceRole(deps, manager, { userId: member.userId, role: "owner" })).toEqual(forbidden);
  expect(await changeWorkspaceRole(deps, manager, { userId: member.userId, role: "manager" })).toEqual(forbidden);
  expect(await changeWorkspaceRole(deps, manager, { userId: owner.userId, role: "member" })).toEqual(forbidden);
  expect(await changeWorkspaceRole(deps, manager, { userId: manager.userId, role: "owner" })).toEqual(forbidden);
  expect(await setAgentPermission(deps, manager, { userId: member.userId, allowed: true })).toEqual(forbidden);

  expect(await peopleSeenBy(deps, owner)).toEqual(["Ada:owner", "Mia:manager", "Grace:member"]);
});

// fails if: an Owner cannot name a Manager, or the Manager keeps managing people after being made a member (#952)
it("an Owner makes a member Manager, and the Manager made member again loses People at once", async () => {
  const deps = makeTestDeps();
  const { owner, member } = await acme(deps);

  const named = await changeWorkspaceRole(deps, owner, { userId: member.userId, role: "manager" });
  expect(named.ok && named.value.role).toBe("manager");
  const asManager = { ...member, role: "manager" as const };
  expect((await invitePerson(deps, asManager, { email: "max@acme.test" })).ok).toBe(true);

  await changeWorkspaceRole(deps, owner, { userId: member.userId, role: "member" });

  // The removal reads the caller's role after the workspace lock: the session's "manager" no longer counts.
  const other = (await personIn(deps, owner.workspaceId, max, "member")).auth;
  expect(await removeFromWorkspace(deps, asManager, { userId: other.userId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await peopleSeenBy(deps, { ...member, role: "member" })).toBe("forbidden");
});

// fails if: a Manager sees or removes the people of another workspace (#952)
it("a Manager sees only their workspace, and a person of another one is not found", async () => {
  const deps = makeTestDeps();
  const { manager } = await acme(deps);
  const globex = (await ownerOfNewWorkspace(deps, linus, "Globex")).auth;
  const stranger = (await personIn(deps, globex.workspaceId, max, "member")).auth;

  expect(await peopleSeenBy(deps, manager)).toEqual(["Ada:owner", "Mia:manager", "Grace:member"]);
  expect(await removeFromWorkspace(deps, manager, { userId: stranger.userId })).toEqual({
    ok: false,
    error: { code: "member_not_found" },
  });
  expect(await peopleSeenBy(deps, globex)).toEqual(["Linus:owner", "Max:member"]);
});

// fails if: a member learns from the refusal whether someone is in the workspace: forbidden comes before not found
it("a member removing a person not in the workspace gets forbidden, not member_not_found", async () => {
  const deps = makeTestDeps();
  const { member } = await acme(deps);
  const stranger = (await ownerOfNewWorkspace(deps, linus, "Globex")).auth;

  expect(await removeFromWorkspace(deps, member, { userId: stranger.userId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
});

// fails if: a Room left with nobody goes to the Manager who removed its only person, who then reads it (ADR-0107)
it("a Manager removing the only person of a Room does not inherit it: the oldest Owner does", async () => {
  const deps = makeTestDeps();
  const { owner, manager, member } = await acme(deps);
  const room = await createRoom(deps, member, { name: "Grace private" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;

  expect(await removeFromWorkspace(deps, manager, { userId: member.userId })).toEqual({ ok: true, value: null });

  expect((await getRoom(deps, manager, roomId)).ok).toBe(false);
  expect((await listRoomEvents(deps, manager, { roomId, limit: 50 })).ok).toBe(false);
  const kept = await getRoom(deps, owner, roomId);
  if (!kept.ok) throw new Error(kept.error.code);
  expect(kept.value.members.map((person) => `${person.name}:${person.role}`)).toEqual(["Ada:admin"]);
});

// fails if: a Manager is refused Usage, which the founder gave them, or a member gets it (ADR-0107); or a Manager gets
// it in dollars, which only whoever sees billing gets (#1340)
it("a Manager reads the workspace's Usage in credits, never in dollars, and a member is refused it", async () => {
  const deps = makeTestDeps();
  const { manager, member } = await acme(deps);
  const january = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z"), timeZone: "UTC" };

  const seen = await getCreditUsage(deps, manager, january);

  expect(seen.ok && [seen.value.total.count, seen.value.money]).toEqual([0, null]);
  expect(await getCreditUsage(deps, member, january)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await getWorkspaceUsage(deps, manager, january)).toEqual({ ok: false, error: { code: "forbidden" } });
});

const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

/** Ada and Bea own Acme, Ada first; Grace, a member, has a Room of her own. */
async function twoOwners(deps: TestDeps) {
  const { owner, member } = await acme(deps);
  const second = (await personIn(deps, owner.workspaceId, bea, "owner")).auth;
  const room = await createRoom(deps, member, { name: "Grace private" });
  if (!room.ok) throw new Error(room.error.code);
  return { ada: owner, bea: second, grace: member, roomId: room.value.id };
}

const adminsOf = async (deps: TestDeps, viewer: AuthContext, roomId: string) => {
  const room = await getRoom(deps, viewer, roomId);
  if (!room.ok) throw new Error(room.error.code);
  return room.value.members.map((person) => `${person.name}:${person.role}`);
};

// fails if: an Owner who removes the last person of a Room does not keep it, but the oldest Owner does
it("an Owner removing the only person of a Room keeps it, not the oldest Owner", async () => {
  const deps = makeTestDeps();
  const { ada, bea: second, grace, roomId } = await twoOwners(deps);

  expect(await removeFromWorkspace(deps, second, { userId: grace.userId })).toEqual({ ok: true, value: null });

  expect(await adminsOf(deps, ada, roomId)).toEqual(["Bea:admin"]);
});

// fails if: an Owner who leaves hands their Room to themself instead of to the oldest Owner who stays
it("an Owner who leaves hands the Room only they were in to the oldest Owner who stays", async () => {
  const deps = makeTestDeps();
  const { ada, bea: second } = await twoOwners(deps);
  const room = await createRoom(deps, second, { name: "Bea private" });
  if (!room.ok) throw new Error(room.error.code);

  expect(await removeFromWorkspace(deps, second, { userId: second.userId })).toEqual({ ok: true, value: null });

  expect(await adminsOf(deps, ada, room.value.id)).toEqual(["Ada:admin"]);
});

// fails if: a member invites, resends or revokes an invite (#952: only an Owner or a Manager manages people)
it("a member is refused inviting, resending and revoking an invite", async () => {
  const deps = makeTestDeps();
  const { owner, member } = await acme(deps);
  const invited = await invitePerson(deps, owner, { email: "max@acme.test" });
  if (!invited.ok) throw new Error(invited.error.code);
  const forbidden = { ok: false, error: { code: "forbidden" } };

  expect(await invitePerson(deps, member, { email: "other@acme.test" })).toEqual(forbidden);
  expect(await resendInvite(deps, member, { inviteId: invited.value.invite.id })).toEqual(forbidden);
  expect(await revokeInvite(deps, member, { inviteId: invited.value.invite.id })).toEqual(forbidden);
});
