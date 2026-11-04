import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { signIn } from "../../testing/sign-in.ts";
import { createAgent } from "../agents/index.ts";
import { createWorkspace, invitePerson, resolveViewer } from "../identity/index.ts";
import { entryAccess } from "../library/index.ts";
import { acceptInviteIntoDefaultRoom } from "./accept-invite-into-default-room.ts";
import { addRoomAgent } from "./add-room-agent.ts";
import { addRoomMember } from "./add-room-member.ts";
import { archiveRoom } from "./archive-room.ts";
import { changeMemberRole } from "./change-member-role.ts";
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  renameConversation,
  restoreConversationsIn,
} from "./conversations.ts";
import { createRoom } from "./create-room.ts";
import { followMentions } from "./follow-mentions.ts";
import { getRoom } from "./get-room.ts";
import { joinRoom } from "./join-room.ts";
import { listAccessLog } from "./list-access-log.ts";
import { listAllRooms } from "./list-all-rooms.ts";
import { listRoomEvents } from "./list-room-events.ts";
import { listRooms } from "./list-rooms.ts";
import { postMessage } from "./post-message.ts";
import { removeFromWorkspace } from "./remove-from-workspace.ts";
import { removeRoomMember } from "./remove-room-member.ts";
import { searchWork } from "./search-work.ts";

// ADR-0086: a conversation of the personal chat is a Room of kind `personal`, with its owner as its one member. Only
// they read it, not an Owner of the workspace; no list, search or reading of Rooms shows it to anyone.

type TestDeps = ReturnType<typeof makeTestDeps>;

/** Test deps whose clock moves a second at each reading: ids made one after the other sort in that order. */
function tickingDeps() {
  let now = Date.parse("2026-03-01T10:00:00.000Z");
  return makeTestDeps({
    clock: {
      now: () => {
        now += 1000;
        return new Date(now);
      },
    },
  });
}

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };

/** Ada, Owner of Acme; Bea, a member of it; Linus, Owner of Globex. */
async function people(deps: TestDeps, defaultRoom = true) {
  let owner: AuthContext;
  if (defaultRoom) {
    owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  } else {
    const headers = await signIn(deps, "google", ada);
    const viewer = await resolveViewer(deps, headers);
    if (!viewer) throw new Error("not signed in");
    // A workspace from before #115, as the legacy invitation test creates it.
    const created = await createWorkspace(deps, viewer, { name: "Acme" }, async () => undefined);
    if (!created.ok) throw new Error(created.error.code);
    const auth = (await resolveViewer(deps, headers))?.auth;
    if (!auth) throw new Error("not in workspace");
    owner = auth;
  }
  const { auth: member } = await personIn(deps, owner.workspaceId, bea, "member");
  const { auth: outsider } = await ownerOfNewWorkspace(deps, linus, "Globex");
  return { owner, member, outsider };
}

async function conversationOf(deps: TestDeps, auth: AuthContext, title?: string) {
  const created = await createConversation(deps, auth, { title });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function post(deps: TestDeps, auth: AuthContext, roomId: string, text: string, eventId = randomUUID()) {
  const posted = await postMessage(deps, auth, { roomId, eventId, text });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value;
}

// fails if: the owner cannot create, list, open, rename or delete their conversation; its messages lose their seq or
// their idempotence; or a deleted conversation is still read, by its owner too
it("the owner creates, lists, opens, writes in, renames and deletes their conversation", async () => {
  const deps = tickingDeps();
  const { member: bea } = await people(deps);

  const untitled = await createConversation(deps, bea, {});
  expect(untitled.ok && untitled.value.title).toBe(null);
  const id = await conversationOf(deps, bea, "Launch notes");
  expect(await getConversation(deps, bea, id)).toMatchObject({
    ok: true,
    value: { title: "Launch notes", lastSeq: 0 },
  });

  const eventId = randomUUID();
  const first = await post(deps, bea, id, "What did we decide?", eventId);
  const again = await post(deps, bea, id, "What did we decide?", eventId);
  const second = await post(deps, bea, id, "And the date?");
  expect([first.event.seq, again.resent, again.event.seq, second.event.seq]).toEqual([1, true, 1, 2]);
  const events = await listRoomEvents(deps, bea, { roomId: id, limit: 50 });
  expect(events.ok && events.value.events.map((event) => event.seq)).toEqual([1, 2]);
  expect(await getConversation(deps, bea, id)).toMatchObject({ ok: true, value: { lastSeq: 2 } });

  expect(await renameConversation(deps, bea, { conversationId: id, title: "Launch" })).toMatchObject({
    ok: true,
    value: { id, title: "Launch" },
  });
  const listed = await listConversations(deps, bea, { limit: 10 });
  expect(listed.conversations.map((conversation) => [conversation.id, conversation.title])).toEqual([
    [id, "Launch"],
    [untitled.ok ? untitled.value.id : "", null],
  ]);

  expect(await deleteConversation(deps, bea, { conversationId: id })).toEqual({ ok: true, value: undefined });
  const notFound = { ok: false, error: { code: "conversation_not_found" } };
  expect(await getConversation(deps, bea, id)).toEqual(notFound);
  expect(await renameConversation(deps, bea, { conversationId: id, title: "Back" })).toEqual(notFound);
  expect(await deleteConversation(deps, bea, { conversationId: id })).toEqual(notFound);
  expect(await listRoomEvents(deps, bea, { roomId: id, limit: 50 })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  const postedAfter = await postMessage(deps, bea, { roomId: id, eventId: randomUUID(), text: "Still here?" });
  expect(postedAfter).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect((await listConversations(deps, bea, { limit: 10 })).conversations.map((c) => c.id)).not.toContain(id);
});

// fails if: returning through an invite leaves a person's conversations unreachable, restores deleted conversations
// or ordinary Rooms, or lets another person read the conversations while their owner is away or after their return
it.each([
  { name: "with a default Room", defaultRoom: true },
  { name: "in a legacy workspace without a default Room", defaultRoom: false },
])(
  "returning to the workspace restores only one's kept personal conversations, still private ($name)",
  async ({ defaultRoom }) => {
    const deps = tickingDeps();
    const { owner, member, outsider } = await people(deps, defaultRoom);
    const { auth: carl } = await personIn(deps, owner.workspaceId, cal, "member");
    const carlsConversation = await conversationOf(deps, carl, "Carl's conversation");
    const first = await conversationOf(deps, member, "Kept first");
    const second = await conversationOf(deps, member, "Kept second");
    await post(deps, member, first, "Remember this");
    const deleted = await conversationOf(deps, member, "Deleted");
    expect(await deleteConversation(deps, member, { conversationId: deleted })).toEqual({ ok: true, value: undefined });
    const team = await createRoom(deps, member, { name: "Team" });
    if (!team.ok) throw new Error(team.error.code);

    expect(await removeFromWorkspace(deps, owner, { userId: member.userId })).toEqual({ ok: true, value: null });
    // Removed participations have no public reader: inspect their history to distinguish a new row from reactivation.
    const participations = async (roomId = first) =>
      (
        await deps.db.$client.query(
          "select id, status, removed_at from room_member where room_id = $1 order by created_at, id",
          [roomId],
        )
      ).rows;
    const removed = await participations();
    expect(removed).toEqual([{ id: expect.any(String), status: "removed", removed_at: expect.any(Date) }]);
    const carlsParticipation = await participations(carlsConversation);
    expect(carlsParticipation).toEqual([{ id: expect.any(String), status: "active", removed_at: null }]);
    const notFound = { ok: false, error: { code: "conversation_not_found" } };
    expect(await getConversation(deps, member, first)).toEqual(notFound);
    expect((await listConversations(deps, member, { limit: 10 })).conversations).toEqual([]);
    expect(await postMessage(deps, member, { roomId: first, eventId: randomUUID(), text: "Away" })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect(await deps.roomReaders.read(deps, member, { roomId: first, after: 0 })).toEqual({
      events: [],
      ended: "not_a_member",
      reading: false,
    });
    await expect(
      deps.db.$client.query(
        `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
       values (gen_random_uuid(), $1, $2, $3, 'member', 'active', now())`,
        [owner.workspaceId, first, carl.userId],
      ),
    ).rejects.toThrow(/only its owner/);

    const privateToOthers = async () => {
      for (const other of [owner, carl, outsider]) {
        expect((await listConversations(deps, other, { limit: 10 })).conversations.map((c) => c.id)).toEqual(
          other === carl ? [carlsConversation] : [],
        );
        for (const id of [first, second, deleted]) {
          expect(await getConversation(deps, other, id)).toEqual(notFound);
          expect(await listRoomEvents(deps, other, { roomId: id, limit: 50 })).toEqual({
            ok: false,
            error: { code: "room_not_found" },
          });
          expect(await deps.roomReaders.read(deps, other, { roomId: id, after: 0 })).toEqual({
            events: [],
            ended: "not_a_member",
            reading: false,
          });
        }
      }
    };
    await privateToOthers();

    expect((await invitePerson(deps, owner, { email: bea.email })).ok).toBe(true);
    const headers = await signIn(deps, "google", bea);
    const viewer = await resolveViewer(deps, headers);
    if (!viewer) throw new Error("not signed in");
    expect(viewer.auth).toBe(null);
    const token = new URL(deps.mailer.lastLinkTo(bea.email)).hash.replace(/^#token=/, "");
    await expect(acceptInviteIntoDefaultRoom(deps, viewer, token, entryAccess)).resolves.toMatchObject({ ok: true });
    const returned = (await resolveViewer(deps, headers))?.auth;
    if (!returned) throw new Error("not in workspace after accepting the invite");

    expect(await participations()).toEqual([
      removed[0],
      { id: expect.any(String), status: "active", removed_at: null },
    ]);
    expect((await listConversations(deps, returned, { limit: 10 })).conversations.map((c) => c.id)).toEqual([
      second,
      first,
    ]);
    expect(await getConversation(deps, returned, first)).toMatchObject({ ok: true, value: { title: "Kept first" } });
    expect(await getConversation(deps, returned, second)).toMatchObject({ ok: true, value: { title: "Kept second" } });
    const events = await listRoomEvents(deps, returned, { roomId: first, limit: 50 });
    expect(
      events.ok && events.value.events.filter((event) => event.type === "message.posted").map((e) => e.payload),
    ).toEqual([{ text: "Remember this" }]);
    expect((await post(deps, returned, first, "Back")).event.type).toBe("message.posted");
    expect(await getConversation(deps, returned, deleted)).toEqual(notFound);
    expect((await participations(deleted)).map((participation) => participation.status)).toEqual(["removed"]);
    expect(await participations(carlsConversation)).toEqual(carlsParticipation);
    expect((await listRooms(deps, returned)).map((room) => room.name)).toEqual(defaultRoom ? ["General"] : []);
    expect(await getRoom(deps, returned, team.value.id)).toEqual({ ok: false, error: { code: "room_not_found" } });
    await privateToOthers();
  },
);

// fails if: returning to one workspace restores the same person's conversations in another workspace
it("returning after another workspace restores only the conversations of the workspace being joined", async () => {
  const deps = tickingDeps();
  const { owner, member, outsider } = await people(deps);
  const acme = await conversationOf(deps, member, "Acme conversation");
  const joinThroughInvite = async (inviter: AuthContext) => {
    expect((await invitePerson(deps, inviter, { email: bea.email })).ok).toBe(true);
    const headers = await signIn(deps, "google", bea);
    const viewer = await resolveViewer(deps, headers);
    if (!viewer) throw new Error("not signed in");
    expect(viewer.auth).toBe(null);
    const token = new URL(deps.mailer.lastLinkTo(bea.email)).hash.replace(/^#token=/, "");
    await expect(acceptInviteIntoDefaultRoom(deps, viewer, token, entryAccess)).resolves.toMatchObject({ ok: true });
    const auth = (await resolveViewer(deps, headers))?.auth;
    if (!auth) throw new Error("not in workspace after accepting the invite");
    expect(auth).toEqual({ userId: member.userId, workspaceId: inviter.workspaceId, role: "member" });
    return auth;
  };

  expect(await removeFromWorkspace(deps, owner, { userId: member.userId })).toEqual({ ok: true, value: null });
  const inGlobex = await joinThroughInvite(outsider);
  expect((await listConversations(deps, inGlobex, { limit: 10 })).conversations).toEqual([]);
  expect(await getConversation(deps, inGlobex, acme)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  const globex = await conversationOf(deps, inGlobex, "Globex conversation");
  expect(await removeFromWorkspace(deps, outsider, { userId: member.userId })).toEqual({ ok: true, value: null });

  const inAcme = await joinThroughInvite(owner);
  expect((await listConversations(deps, inAcme, { limit: 10 })).conversations.map((c) => c.id)).toEqual([acme]);
  expect(await getConversation(deps, inAcme, globex)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  // The public reader hides removed history; assert the other workspace's participation stays removed too.
  const { rows } = await deps.db.$client.query(
    "select user_id, status from room_member where workspace_id = $1 and room_id = $2 order by created_at, id",
    [outsider.workspaceId, globex],
  );
  expect(rows).toEqual([{ user_id: member.userId, status: "removed" }]);
});

// fails if: restoring conversations without rejoining the workspace swallows the entry refusal or creates access
it("restoring a removed person's conversations refuses entry and creates no active participation", async () => {
  const deps = makeTestDeps();
  const { owner, member, outsider } = await people(deps);
  const id = await conversationOf(deps, member, "Kept while away");
  expect(await removeFromWorkspace(deps, owner, { userId: member.userId })).toEqual({ ok: true, value: null });

  await expect(deps.db.transaction((tx) => restoreConversationsIn(tx, deps, member))).rejects.toEqual({
    code: "not_in_workspace",
  });

  // Historical rows are not exposed by a public reader; no new active row may grant access after the refusal.
  const { rows } = await deps.db.$client.query(
    "select count(*)::int as count from room_member where workspace_id = $1 and room_id = $2 and status = 'active'",
    [member.workspaceId, id],
  );
  expect(rows).toEqual([{ count: 0 }]);
  for (const person of [member, owner, outsider]) {
    expect(await getConversation(deps, person, id)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
    expect((await listConversations(deps, person, { limit: 10 })).conversations).toEqual([]);
  }
});

// fails if: a person removed from the workspace while their conversation was being created still gets it
it("a person removed from the workspace while creating a conversation gets none", async () => {
  const deps = makeTestDeps();
  const { member: bea } = await people(deps);
  const { pending } = await holdingWorkspace(bea.workspaceId, async () => {
    const creating = await startAndWait(1, () => createConversation(deps, bea, { title: "Late" }));
    await deps.db.$client.query(
      "update workspace_member set status = 'removed', removed_at = now() where workspace_id = $1 and user_id = $2",
      [bea.workspaceId, bea.userId],
    );
    return creating;
  });
  expect(await pending).toEqual({ ok: false, error: { code: "not_in_workspace" } });
  const { rows } = await deps.db.$client.query("select id from room where kind = 'personal'");
  expect(rows).toEqual([]);
});

// fails if: a page repeats or skips a conversation, the order is not the most recent first, or the last page says
// another follows
it("the list comes the most recent first, a page at a time", async () => {
  const deps = tickingDeps();
  const { member: bea } = await people(deps);
  const ids: string[] = [];
  for (const title of ["One", "Two", "Three"]) ids.push(await conversationOf(deps, bea, title));

  const first = await listConversations(deps, bea, { limit: 2 });
  expect(first.conversations.map((conversation) => conversation.title)).toEqual(["Three", "Two"]);
  expect(first.next).toBe(ids[1]);
  const second = await listConversations(deps, bea, { before: first.next, limit: 2 });
  expect(second.conversations.map((conversation) => conversation.title)).toEqual(["One"]);
  expect(second).not.toHaveProperty("next");
  const exact = await listConversations(deps, bea, { limit: 3 });
  expect(exact.conversations).toHaveLength(3);
  expect(exact).not.toHaveProperty("next");
  const one = await listConversations(deps, bea, { limit: 1 });
  expect([one.conversations.map((conversation) => conversation.title), one.next]).toEqual([["Three"], ids[2]]);
  const capped = await listConversations(deps, bea, { limit: 500 });
  expect(capped.conversations).toHaveLength(3);
});

// fails if: another person of the workspace, an Owner of it or a person of another workspace reads, writes in,
// renames, deletes, opens as a Room or joins someone's conversation, or an Owner's attempt is recorded as an opening
it("nobody but the owner reaches the conversation, an Owner of the workspace included", async () => {
  const deps = makeTestDeps();
  const { owner, member: bea, outsider } = await people(deps);
  const id = await conversationOf(deps, bea, "Private");
  await post(deps, bea, id, "only mine");

  for (const other of [owner, outsider]) {
    expect(await getConversation(deps, other, id)).toEqual({ ok: false, error: { code: "conversation_not_found" } });
    expect(await renameConversation(deps, other, { conversationId: id, title: "Mine now" })).toEqual({
      ok: false,
      error: { code: "conversation_not_found" },
    });
    expect(await deleteConversation(deps, other, { conversationId: id })).toEqual({
      ok: false,
      error: { code: "conversation_not_found" },
    });
    expect(await getRoom(deps, other, id)).toEqual({ ok: false, error: { code: "room_not_found" } });
    expect(await listRoomEvents(deps, other, { roomId: id, limit: 50 })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect(await postMessage(deps, other, { roomId: id, eventId: randomUUID(), text: "hi" })).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect(await joinRoom(deps, other, { roomId: id, eventId: randomUUID() }, entryAccess)).toEqual({
      ok: false,
      error: { code: "room_not_found" },
    });
    expect((await listConversations(deps, other, { limit: 10 })).conversations).toEqual([]);
  }
  const log = await listAccessLog(deps, owner, {});
  expect(log.ok && log.value.entries).toEqual([]);
  expect(await getConversation(deps, bea, id)).toMatchObject({ ok: true, value: { title: "Private" } });
  // A Room's id is not a conversation's: the conversation routes do not open a Room.
  const [general] = await listRooms(deps, owner);
  expect(await getConversation(deps, owner, general?.id ?? "")).toEqual({
    ok: false,
    error: { code: "conversation_not_found" },
  });
});

// fails if: a list or a search of Rooms shows a personal conversation, to its owner or to an Owner of the workspace
it("no list or search of Rooms shows a conversation, to its owner or to an Owner", async () => {
  const deps = makeTestDeps();
  const { owner, member: bea } = await people(deps);
  const id = await conversationOf(deps, bea, "Quarterly plan");
  await post(deps, bea, id, "quarterly numbers");
  const own = await conversationOf(deps, owner, "Quarterly mine");
  await post(deps, owner, own, "quarterly owner numbers");

  // A Room of Bea's, which the same lists and search do show.
  const team = await createRoom(deps, bea, { name: "Quarterly room" });
  if (!team.ok) throw new Error(team.error.code);

  expect((await listRooms(deps, owner)).map((room) => room.name)).toEqual(["General"]);
  expect((await listRooms(deps, bea)).map((room) => room.name)).toEqual(["Quarterly room"]);
  for (const person of [owner, bea]) {
    expect(await listRooms(deps, person, { archived: true })).toEqual([]);
    const found = await searchWork(deps, person, { query: "quarterly" });
    expect(found.messages).toEqual([]);
    expect(found.rooms.map((room) => room.name)).toEqual(person === bea ? ["Quarterly room"] : []);
  }
  const all = await listAllRooms(deps, owner);
  expect(all.ok && all.value.map((room) => room.name).sort()).toEqual(["General", "Quarterly room"]);
});

// fails if: a person or an agent enters a personal conversation, its owner leaves it or becomes its admin, or it is
// archived, even by its owner who is an Owner of the workspace
it("nobody enters or leaves a conversation, and it is never archived", async () => {
  const deps = makeTestDeps();
  const { owner, member: bea } = await people(deps);
  const id = await conversationOf(deps, owner, "Mine");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const notFound = { ok: false, error: { code: "room_not_found" } };

  expect(
    await addRoomMember(deps, owner, { roomId: id, eventId: randomUUID(), userId: bea.userId }, entryAccess),
  ).toEqual(notFound);
  expect(
    await changeMemberRole(deps, owner, { roomId: id, eventId: randomUUID(), userId: owner.userId, role: "admin" }),
  ).toEqual(notFound);
  expect(await removeRoomMember(deps, owner, { roomId: id, eventId: randomUUID(), userId: owner.userId })).toEqual(
    notFound,
  );
  const added = await addRoomAgent(deps, owner, { roomId: id, eventId: randomUUID(), agentId: agent.value.id });
  expect(added.ok).toBe(false);
  const archived = await archiveRoom(deps, owner, { roomId: id, eventId: randomUUID() });
  expect(archived.ok).toBe(false);

  const events = await listRoomEvents(deps, owner, { roomId: id, limit: 50 });
  expect(events.ok && events.value.events).toEqual([]);
  expect(await getConversation(deps, owner, id)).toMatchObject({ ok: true, value: { title: "Mine" } });

  // The same changes in a Room of the same person go through.
  const room = await createRoom(deps, owner, { name: "Team" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const changes = [
    await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: bea.userId }, entryAccess),
    await changeMemberRole(deps, owner, { roomId, eventId: randomUUID(), userId: bea.userId, role: "admin" }),
    await removeRoomMember(deps, bea, { roomId, eventId: randomUUID(), userId: bea.userId }),
    await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: agent.value.id }),
    await archiveRoom(deps, owner, { roomId, eventId: randomUUID() }),
  ];
  expect(changes.map((change) => change.ok)).toEqual([true, true, true, true, true]);
});

// fails if: the shared reader of the live stream gives the events of a conversation to an Owner of the workspace, or
// stops giving them to its owner
it("the live stream reads a conversation's events to its owner only", async () => {
  const deps = makeTestDeps();
  const { owner, member: bea } = await people(deps);
  const id = await conversationOf(deps, bea, "Live");
  const { event } = await post(deps, bea, id, "live");

  const [theirs, ownerOfWorkspace] = await Promise.all([
    deps.roomReaders.read(deps, bea, { roomId: id, after: 0 }),
    deps.roomReaders.read(deps, owner, { roomId: id, after: 0 }),
  ]);

  expect(theirs.events.map((read) => read.seq)).toEqual([event.seq]);
  expect(ownerOfWorkspace).toEqual({ events: [], ended: "not_a_member", reading: false });

  // A Room of Bea's, which the Owner reads without being a member of it (#21).
  const room = await createRoom(deps, bea, { name: "Team" });
  if (!room.ok) throw new Error(room.error.code);
  const inRoom = await post(deps, bea, room.value.id, "team");
  const read = await deps.roomReaders.read(deps, owner, { roomId: room.value.id, after: 0 });
  expect([read.events.map((one) => one.seq), read.reading]).toEqual([[inRoom.event.seq], true]);
});

// fails if: the database lets a second person or an admin into a personal conversation, an agent of a Room into it,
// a conversation become a Room, or a Room's event be deleted
it("the database keeps a conversation to its owner, as a member, with no agents, and the log of a Room whole", async () => {
  const deps = makeTestDeps();
  const { owner, member: bea } = await people(deps);
  const id = await conversationOf(deps, bea, "Kept");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const sql = deps.db.$client;

  await expect(
    sql.query(
      `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
       values (gen_random_uuid(), $1, $2, $3, 'member', 'active', now())`,
      [owner.workspaceId, id, owner.userId],
    ),
  ).rejects.toThrow(/only its owner/);
  await expect(sql.query("update room_member set role = 'admin' where room_id = $1", [id])).rejects.toThrow(
    /stays a member/,
  );
  await expect(
    sql.query(
      `insert into room_agent (id, workspace_id, room_id, agent_id, status, created_at)
       values (gen_random_uuid(), $1, $2, $3, 'active', now())`,
      [owner.workspaceId, id, agent.value.id],
    ),
  ).rejects.toThrow(/no agents/);
  await expect(sql.query("update room set kind = 'room' where id = $1", [id])).rejects.toThrow(/kind of a Room/);
  await expect(sql.query("update room set archived_at = now() where id = $1", [id])).rejects.toThrow(
    /room_personal_not_archived_check/,
  );
  const [general] = await listRooms(deps, owner);
  await post(deps, owner, general?.id ?? "", "kept");
  await expect(sql.query("delete from room_event where room_id = $1", [general?.id])).rejects.toThrow(
    /only receives inserts/,
  );
  await expect(sql.query("update room set deleted_at = now() where id = $1", [general?.id])).rejects.toThrow(
    /room_deleted_personal_check/,
  );
});

// fails if: a mention in a personal conversation is written, notifies someone or marks their Room list, for a person of
// the workspace, its Owner or someone of another workspace (ADR-0086): a mention there would tell them the conversation
// exists, and bring its text to them
it("a mention in a conversation is refused and reaches nobody, an Owner and another workspace included", async () => {
  const deps = makeTestDeps();
  const { owner, member, outsider } = await people(deps);
  const { auth: carl } = await personIn(deps, owner.workspaceId, cal, "member");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const heard = new Map<string, string[]>([owner, member, carl, outsider].map((person) => [person.userId, []]));
  const stops = await Promise.all(
    [owner, member, carl, outsider].map((person) =>
      followMentions(deps, person, (roomId) => heard.get(person.userId)?.push(roomId)),
    ),
  );
  const mention = (auth: AuthContext, roomId: string, type: "user" | "agent", id: string) =>
    postMessage(deps, auth, {
      roomId,
      eventId: randomUUID(),
      text: "@someone the secret plan",
      mentions: [{ type, id }],
      mentionSpans: [{ start: 0, end: 8, type, id }],
    });
  const refused = (type: "user" | "agent", id: string) => ({
    ok: false,
    error: { code: "mention_not_available", mention: { type, id } },
  });

  // In a member's conversation, and in the conversation of an Owner of the workspace.
  const conversation = await conversationOf(deps, member, "Mine");
  const ownersConversation = await conversationOf(deps, owner, "Mine too");
  for (const person of [owner, carl, outsider]) {
    expect(await mention(member, conversation, "user", person.userId)).toEqual(refused("user", person.userId));
  }
  expect(await mention(member, conversation, "agent", agent.value.id)).toEqual(refused("agent", agent.value.id));
  expect(await mention(owner, ownersConversation, "user", member.userId)).toEqual(refused("user", member.userId));
  for (const [auth, id] of [
    [member, conversation],
    [owner, ownersConversation],
  ] as const) {
    const events = await listRoomEvents(deps, auth, { roomId: id, limit: 50 });
    expect(events.ok && events.value.events).toEqual([]);
  }

  // A mention in a Room does reach Carl: by then, those above would have arrived too.
  const team = await createRoom(deps, member, { name: "Team" });
  if (!team.ok) throw new Error(team.error.code);
  const added = await addRoomMember(
    deps,
    member,
    { roomId: team.value.id, eventId: randomUUID(), userId: carl.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const reached = await mention(member, team.value.id, "user", carl.userId);
  expect(reached.ok).toBe(true);
  await expect.poll(() => heard.get(carl.userId)).toEqual([team.value.id]);
  expect(heard.get(owner.userId)).toEqual([]);
  expect(heard.get(member.userId)).toEqual([]);
  expect(heard.get(outsider.userId)).toEqual([]);
  await Promise.all(stops.map((stop) => stop()));

  const marked = async (person: AuthContext) =>
    (await listRooms(deps, person)).filter((room) => room.mentioned).map((room) => room.name);
  expect(await marked(carl)).toEqual(["Team"]);
  expect(await marked(owner)).toEqual([]);
  expect(await marked(outsider)).toEqual([]);
});

// fails if: the title or a message of the conversation reaches the log (ADR-0014)
it("the log of a conversation carries ids, never its title", async () => {
  const deps = makeTestDeps();
  const { member: bea } = await people(deps);
  const id = await conversationOf(deps, bea, "Secret title");
  await renameConversation(deps, bea, { conversationId: id, title: "Another secret" });
  await post(deps, bea, id, "a secret message");
  await deleteConversation(deps, bea, { conversationId: id });

  const lines = JSON.stringify(deps.logger.lines);
  expect(lines).not.toMatch(/secret/i);
  const ids = {
    roomId: toPublicId("room", id),
    workspaceId: toPublicId("workspace", bea.workspaceId),
    userId: toPublicId("user", bea.userId),
  };
  for (const message of ["conversation created", "conversation renamed", "conversation deleted"]) {
    const line = deps.logger.lines.find((logged) => (logged.msg ?? logged.message) === message);
    expect(line).toMatchObject(ids);
  }
});
