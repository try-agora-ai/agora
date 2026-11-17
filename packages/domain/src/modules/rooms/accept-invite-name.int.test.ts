import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { signIn, signInWithEmailLink } from "../../testing/sign-in.ts";
import { createWorkspace, invitePerson, listMembers, resolveViewer, viewInvite } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { acceptInviteIntoDefaultRoom } from "./accept-invite-into-default-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";

// #1080: an invited person joins with the name of the account they signed in with, or gives it when the sign-in had
// none (the email link). The local part of the address is never used for them.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada Lovelace" };
const grace = { subject: "google-grace", email: "grace.h@acme.test", name: "Grace Hopper" };

async function viewerOf(deps: TestDeps, headers: Headers) {
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");
  return viewer;
}

async function inviteOf(deps: TestDeps, owner: AuthContext, email: string) {
  const sent = await invitePerson(deps, owner, { email });
  if (!sent.ok) throw new Error(sent.error.code);
  return new URL(deps.mailer.lastLinkTo(email)).hash.replace(/^#token=/, "");
}

/** The names of the workspace's members and the `member.added` names in the Room everyone joins, as `owner` sees them. */
async function namesSeenBy(deps: TestDeps, owner: AuthContext) {
  const members = await listMembers(deps, owner);
  if (!members.ok) throw new Error(members.error.code);
  const general = (await listRooms(deps, owner)).find((room) => room.name === "General");
  if (!general) throw new Error("no General Room");
  const log = await listRoomEvents(deps, owner, { roomId: general.id, limit: 50 });
  if (!log.ok) throw new Error("room_not_found");
  return {
    members: members.value.members.map((member) => member.name),
    added: log.value.events.flatMap((event) => (event.type === "member.added" ? [event.payload.name] : [])),
  };
}

// fails if: a person whose account has a name is asked for one, or joins under anything but the account's name
it("a person who signs in with an account that has a name joins with that name, and is not asked for one", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const token = await inviteOf(deps, owner.auth, grace.email);
  const headers = await signIn(deps, "google", grace);

  const preview = await viewInvite(deps, await viewerOf(deps, headers), token);
  // A name sent anyway (a stale screen) does not replace the account's.
  const joined = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, headers), token, entryAccess, "Other");

  expect(preview.ok && preview.value.nameRequired).toBe(false);
  expect(joined.ok).toBe(true);
  expect(await namesSeenBy(deps, owner.auth)).toEqual({
    members: ["Ada Lovelace", "Grace Hopper"],
    added: ["Grace Hopper"],
  });
});

// fails if: a person signed in by the email link joins without giving a name, or under the local part of the address
it("a person signed in by the email link gives their name before joining, and joins with it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const token = await inviteOf(deps, owner.auth, grace.email);
  const headers = await signInWithEmailLink(deps, grace.email);

  const preview = await viewInvite(deps, await viewerOf(deps, headers), token);
  const withoutName = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, headers), token, entryAccess);
  const blank = await acceptInviteIntoDefaultRoom(deps, await viewerOf(deps, headers), token, entryAccess, "   ");

  expect(preview).toEqual({
    ok: true,
    value: { workspaceName: "Acme", inviterName: "Ada Lovelace", nameRequired: true },
  });
  expect(withoutName).toEqual({ ok: false, error: { code: "name_required" } });
  expect(blank).toEqual({ ok: false, error: { code: "name_required" } });
  expect((await viewerOf(deps, headers)).auth).toBeNull();
  expect(await namesSeenBy(deps, owner.auth)).toEqual({ members: ["Ada Lovelace"], added: [] });

  const joined = await acceptInviteIntoDefaultRoom(
    deps,
    await viewerOf(deps, headers),
    token,
    entryAccess,
    "  Grace Hopper ",
  );

  expect(joined.ok).toBe(true);
  expect((await viewerOf(deps, headers)).user.name).toBe("Grace Hopper");
  expect(await namesSeenBy(deps, owner.auth)).toEqual({
    members: ["Ada Lovelace", "Grace Hopper"],
    added: ["Grace Hopper"],
  });
});

// fails if: a name of only spaces from the provider is asked for but not replaced, leaving the person blank in the Room
it("a person whose provider gave a name of only spaces gives their name, and joins with it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const token = await inviteOf(deps, owner.auth, grace.email);
  const headers = await signIn(deps, "google", { ...grace, name: "   " });

  const preview = await viewInvite(deps, await viewerOf(deps, headers), token);
  const joined = await acceptInviteIntoDefaultRoom(
    deps,
    await viewerOf(deps, headers),
    token,
    entryAccess,
    "Grace Hopper",
  );

  expect(preview.ok && preview.value.nameRequired).toBe(true);
  expect(joined.ok).toBe(true);
  expect((await viewerOf(deps, headers)).user.name).toBe("Grace Hopper");
  expect(await namesSeenBy(deps, owner.auth)).toEqual({
    members: ["Ada Lovelace", "Grace Hopper"],
    added: ["Grace Hopper"],
  });
});

// fails if: the email link stops naming whoever creates a workspace, leaving the Owner without a name in its Rooms
it("a person signed in by the email link who creates a workspace is still named by their address", async () => {
  const deps = makeTestDeps();
  const headers = await signInWithEmailLink(deps, "ada@acme.test");

  const created = await createWorkspace(deps, await viewerOf(deps, headers), { name: "Acme" }, async () => undefined);

  expect(created.ok).toBe(true);
  expect((await viewerOf(deps, headers)).user.name).toBe("ada");
});
