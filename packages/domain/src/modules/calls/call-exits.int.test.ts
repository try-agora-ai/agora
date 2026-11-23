import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { CallMediaError } from "../../ports/call-media.ts";
import { fakeCallMedia } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomAgentsKnow } from "../../testing/library.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { createCollection, grantAccess, revokeAccess } from "../library/index.ts";
import { removeFromWorkspace, removeRoomMember } from "../rooms/index.ts";
import { withCallExits } from "./call-exits.ts";
import { receiveCallMediaEvent } from "./receive-call-media-event.ts";
import { startCall } from "./start-call.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BEA = { subject: "bea", email: "bea@acme.test", name: "Bea Lima" };
const CID = { subject: "cid", email: "cid@other.test", name: "Cid" };
const DAN = { subject: "dan", email: "dan@other.test", name: "Dan" };

/** A Room of each workspace with Bea, or Dan, in its ongoing call, on the same dependencies. */
async function callsInTwoWorkspaces(media = fakeCallMedia()) {
  const deps = withCallExits(makeTestDeps({ callMedia: media }));
  const inCall = async (founder: typeof ADA, person: typeof BEA) => {
    const { owner, roomId, agentId } = await roomWithAgent(deps, founder);
    const member = await memberOfRoom(deps, owner, roomId, person);
    const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
    if (!started.ok) throw new Error(started.error.code);
    const callId = started.value.callId;
    return { owner, member, roomId, callId, room: toPublicId("call", callId) };
  };
  return { deps, media, acme: await inCall(ADA, BEA), other: await inCall(CID, DAN) };
}

const out = (room: string, userId: string) => ({ room, identity: toPublicId("user", userId) });

// fails if: a member removed by an admin, or who leaves, keeps hearing the Room's call; or a call of another workspace
// is touched
it.each([
  ["removed by an admin", "owner"],
  ["gone of their own will", "member"],
] as const)("a member %s is taken out of the Room's ongoing call, and only of it", async (_name, who) => {
  const { deps, media, acme } = await callsInTwoWorkspaces();

  const removed = await removeRoomMember(deps, acme[who], {
    roomId: acme.roomId,
    eventId: randomUUID(),
    userId: acme.member.userId,
  });

  expect(removed.ok).toBe(true);
  expect(media.removed).toEqual([out(acme.room, acme.member.userId)]);
});

// fails if: a member suspended for a Collection they no longer read keeps hearing the Room's call
it("a member suspended in the Room is taken out of its ongoing call", async () => {
  const { deps, media, acme } = await callsInTwoWorkspaces();
  const created = await createCollection(deps, acme.owner, { name: "Engineering", items: [] });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  const granted = await grantAccess(deps, acme.owner, { collectionId, userId: acme.member.userId });
  if (!granted.ok) throw new Error(granted.error.code);
  await roomAgentsKnow(deps, acme.owner, acme.roomId, collectionId);

  const revoked = await revokeAccess(deps, acme.owner, { collectionId, userId: acme.member.userId });

  expect(revoked).toMatchObject({ ok: true, value: { suspended: 1 } });
  expect(media.removed).toEqual([out(acme.room, acme.member.userId)]);
});

// fails if: a person taken out of the workspace keeps hearing the call of a Room they were in
it("a person removed from the workspace is taken out of their Rooms' calls", async () => {
  const { deps, media, acme } = await callsInTwoWorkspaces();

  const removed = await removeFromWorkspace(deps, acme.owner, { userId: acme.member.userId });

  expect(removed.ok).toBe(true);
  expect(media.removed).toEqual([out(acme.room, acme.member.userId)]);
});

// fails if: a token still valid after the removal lets the person back into the call, an active member who enters is
// taken out, or a person of another workspace stays in it
it("who enters the call and is not an active member of its Room is taken out at once", async () => {
  const media = fakeCallMedia();
  const { deps, acme, other } = await callsInTwoWorkspaces(media);
  const removed = await removeRoomMember(deps, acme.owner, {
    roomId: acme.roomId,
    eventId: randomUUID(),
    userId: acme.member.userId,
  });
  if (!removed.ok) throw new Error(removed.error.code);
  media.removed.length = 0;

  for (const userId of [acme.owner.userId, acme.member.userId, other.member.userId]) {
    await receiveCallMediaEvent(deps, {
      kind: "participant_joined",
      room: acme.room,
      identity: toPublicId("user", userId),
    });
  }

  expect(media.removed).toEqual([out(acme.room, acme.member.userId), out(acme.room, other.member.userId)]);
});

// fails if: a media server that fails undoes or fails the removal that already committed, or is not logged
it("a media server that cannot take the person out leaves the removal done, and is logged by id only", async () => {
  const media = fakeCallMedia();
  media.removeParticipant = async () => {
    throw new CallMediaError("remove_participant", 503);
  };
  const { deps, acme } = await callsInTwoWorkspaces(media);

  const removed = await removeRoomMember(deps, acme.member, {
    roomId: acme.roomId,
    eventId: randomUUID(),
    userId: acme.member.userId,
  });

  expect(removed.ok).toBe(true);
  const lines = deps.logger.lines.filter((line) => line.msg === "call participant not removed");
  expect(lines.map(({ callId, participant, status }) => ({ callId, participant, status }))).toEqual([
    { callId: acme.room, participant: toPublicId("user", acme.member.userId), status: 503 },
  ]);
});

// fails if: a media server that fails to take out who entered without being a member acknowledges the webhook, so the
// media server does not send it again and the person stays in the call
it("who entered without being a member and could not be taken out fails the webhook, to be sent again", async () => {
  const media = fakeCallMedia();
  const { deps, acme, other } = await callsInTwoWorkspaces(media);
  const taken = media.removeParticipant;
  media.removeParticipant = async () => {
    throw new CallMediaError("remove_participant", 503);
  };
  const joined = {
    kind: "participant_joined",
    room: acme.room,
    identity: toPublicId("user", other.member.userId),
  } as const;

  await expect(receiveCallMediaEvent(deps, joined)).rejects.toBeInstanceOf(CallMediaError);

  media.removeParticipant = taken;
  await receiveCallMediaEvent(deps, joined);
  expect(media.removed).toEqual([out(acme.room, other.member.userId)]);
});
