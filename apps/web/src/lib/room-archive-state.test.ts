import { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import { lastPermissionChange } from "@/hooks/use-room-permissions.ts";
import { archivedAfter } from "./room-members.ts";

// #441: what the log says about the Room's archive, and when the person's permissions have to be read again.

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";

const event = (seq: number, type: RoomEvent["type"], payload: object = {}) =>
  RoomEvent.parse({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
    type,
    author: { type: "user", id: ADA },
    payload,
    createdAt: "2026-10-16T00:00:00.000Z",
  });

// fails if: the Room is archived or not other than as it opened and then as the last archive or restore says
it.each([
  ["opened archived, nothing since", true, [], true],
  ["opened writable, a message since", false, [event(1, "message.posted", { text: "hi" })], false],
  ["opened archived, a message since", true, [event(1, "message.posted", { text: "hi" })], true],
  ["archived since", false, [event(1, "room.archived")], true],
  ["restored since", true, [event(1, "room.restored")], false],
  ["archived, then restored", false, [event(1, "room.archived"), event(2, "room.restored")], false],
  ["restored, then archived", true, [event(1, "room.restored"), event(2, "room.archived")], true],
] as const)("a Room %s is archived or not as the log says", (_case, opened, events, archived) => {
  expect(archivedAfter(opened, [...events])).toBe(archived);
});

// fails if: an archive, a restore or a change of the person's own role does not read the permissions again, or another
// event does
it.each([
  ["an archive", [event(1, "message.posted", { text: "hi" }), event(2, "room.archived")], 2],
  ["a restore", [event(3, "room.restored"), event(4, "message.posted", { text: "hi" })], 3],
  ["the person's promotion", [event(5, "member.promoted", { userId: ADA, name: "Ada" })], 5],
  ["someone else's promotion", [event(6, "member.promoted", { userId: BEA, name: "Bea" })], undefined],
  ["the person's removal", [event(8, "member.removed", { userId: ADA, name: "Ada" })], undefined],
  ["a renamed Room", [event(7, "room.renamed", { name: "Launch" })], undefined],
] as const)("after %s, the permissions are read again from the right seq", (_case, events, seq) => {
  expect(lastPermissionChange([...events], ADA)).toBe(seq);
});
