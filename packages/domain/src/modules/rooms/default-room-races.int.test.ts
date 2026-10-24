import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { invitePerson, resolveViewer, type Viewer } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { acceptInviteIntoDefaultRoom } from "./accept-invite-into-default-room.ts";
import { getRoom } from "./get-room.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { removeFromWorkspace } from "./remove-from-workspace.ts";

// Races between entering the workspace, and with it its default Room, and leaving the workspace (#115, ADR-0026).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const hopper = { subject: "google-hopper", email: "hopper@acme.test", name: "Hopper" };

async function viewerOf(deps: TestDeps, headers: Headers): Promise<Viewer> {
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("not signed in");
  return viewer;
}

/** An Owner invites `account`, who signs in; returns the invitee as a viewer and the token of their link. */
async function invited(deps: TestDeps, owner: AuthContext, account: typeof grace) {
  const sent = await invitePerson(deps, owner, { email: account.email });
  if (!sent.ok) throw new Error(sent.error.code);
  const token = new URL(deps.mailer.lastLinkTo(account.email)).hash.replace(/^#token=/, "");
  const headers = await signIn(deps, "google", account);
  return { headers, viewer: await viewerOf(deps, headers), token };
}

/** `account` joins `owner`'s workspace through an invite; returns who they act as in it. */
async function member(deps: TestDeps, owner: AuthContext, account: typeof grace): Promise<AuthContext> {
  const { headers, viewer, token } = await invited(deps, owner, account);
  const joined = await acceptInviteIntoDefaultRoom(deps, viewer, token, entryAccess);
  if (!joined.ok) throw new Error(joined.error.code);
  const auth = (await viewerOf(deps, headers)).auth;
  if (!auth) throw new Error("the invitee acts in no workspace");
  return auth;
}

async function defaultRoomOf(deps: TestDeps, owner: AuthContext): Promise<string> {
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the Owner is in no Room");
  return room.id;
}

/**
 * The Room's members as `name:role`, sorted (the test clock is fixed, so they all came in at the same instant), and
 * its member events as `type:name` in the order of the log, as `reader` sees them.
 */
async function roomAsSeenBy(deps: TestDeps, reader: AuthContext, roomId: string) {
  const room = await getRoom(deps, reader, roomId);
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!room.ok || !log.ok) return "room_not_found";
  return {
    members: room.value.members.map((person) => `${person.name}:${person.role}`).sort(),
    events: log.value.events.map((event) =>
      event.type === "message.posted" ? event.type : `${event.type}:${"name" in event.payload && event.payload.name}`,
    ),
  };
}

// fails if: accepting an invite while a removal is under way deadlocks, or loses either change
it("an invite accepted while a removal holds the workspace waits for it, then joins the default Room", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await defaultRoomOf(deps, owner.auth);
  const leaving = await member(deps, owner.auth, grace);
  const coming = await invited(deps, owner.auth, hopper);

  // The removal waits at the default Room, holding the workspace and with the list of Grace's Rooms already read.
  const [removing, accepting] = await holdingRoom(roomId, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, owner.auth, { userId: leaving.userId }),
    );
    const { pending: accepting } = await startAndWait(2, () =>
      acceptInviteIntoDefaultRoom(deps, coming.viewer, coming.token, entryAccess),
    );
    return [removing, accepting];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect((await accepting).ok).toBe(true);
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    members: ["Ada:admin", "Hopper:member"],
    events: ["member.added:Grace", "member.removed:Grace", "member.added:Hopper"],
  });
});

// fails if: a removal that starts while an invite is being accepted deadlocks with it, misses the default Room, or
// lets the acceptance write after it
it("a removal while an invite is being accepted waits for the acceptance, then takes the person out of the default Room", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await defaultRoomOf(deps, owner.auth);
  const leaving = await member(deps, owner.auth, grace);
  const coming = await invited(deps, owner.auth, hopper);

  // The acceptance waits at the default Room, holding its invite and the workspace row FOR SHARE.
  const [accepting, removing] = await holdingRoom(roomId, async () => {
    const { pending: accepting } = await startAndWait(1, () =>
      acceptInviteIntoDefaultRoom(deps, coming.viewer, coming.token, entryAccess),
    );
    const { pending: removing } = await startAndWait(2, () =>
      removeFromWorkspace(deps, owner.auth, { userId: leaving.userId }),
    );
    return [accepting, removing];
  });

  expect((await accepting).ok).toBe(true);
  expect(await removing).toEqual({ ok: true, value: null });
  expect(await listRooms(deps, leaving)).toEqual([]);
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    members: ["Ada:admin", "Hopper:member"],
    events: ["member.added:Grace", "member.added:Hopper", "member.removed:Grace"],
  });
});

// fails if: accepting an invite locks the default Room before the workspace row (ADR-0026, order of locks), which
// deadlocks with a removal holding the workspace and reaching for that Room; or does not wait for the removal
it("an invite accepted while a removal holds the workspace takes no lock on the default Room before it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const roomId = await defaultRoomOf(deps, owner.auth);
  const coming = await invited(deps, owner.auth, hopper);

  // A removal stopped right after locking the workspace, before its Rooms.
  const removal = await testWorker().db.$client.connect();
  try {
    await removal.query("begin");
    await removal.query("select id from workspace where id = $1 for no key update", [owner.auth.workspaceId]);
    let settled = false;
    const { pending: accepting } = await startAndWait(1, () =>
      acceptInviteIntoDefaultRoom(deps, coming.viewer, coming.token, entryAccess).finally(() => {
        settled = true;
      }),
    );
    expect(settled).toBe(false);
    // The removal reaches the Room. With the acceptance holding it and waiting for the workspace, this deadlocks.
    await removal.query("select id from room where id = $1 for update", [roomId]);
    await removal.query("commit");

    expect((await accepting).ok).toBe(true);
  } finally {
    removal.release();
  }
  expect(await roomAsSeenBy(deps, owner.auth, roomId)).toEqual({
    members: ["Ada:admin", "Hopper:member"],
    events: ["member.added:Hopper"],
  });
});
