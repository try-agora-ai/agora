import { expect, it } from "vitest";
import type { ListedRoom } from "./api.ts";
import { withRoomMention } from "./room-mentions.ts";

const room: ListedRoom = { id: "room_a", name: "Design team", createdAt: "2026-10-02T10:00:00.000Z" };

// fails if: confirming a read with no @ creates a new list and renders Work again.
it.each([undefined, false])("a read preserves the list when mentioned is %s", (mentioned) => {
  const rooms = [{ ...room, mentioned }];
  expect(withRoomMention(rooms, "room_a", false)).toBe(rooms);
});

// fails if: the guard drops a real change or replaces another Room's object.
it("a mention change replaces only the affected Room", () => {
  const other = { ...room, id: "room_b" };
  const rooms = [{ ...room, mentioned: true }, other];
  const updated = withRoomMention(rooms, "room_a", false);
  expect(updated).toEqual([{ ...room, mentioned: false }, other]);
  expect(updated?.[1]).toBe(other);
  expect(rooms[0]?.mentioned).toBe(true);
  expect(withRoomMention(updated, "room_a", true)?.[0]?.mentioned).toBe(true);
});

// fails if: a read for a Room outside this list replaces the list or makes a loading list empty.
it("an absent Room preserves the list, including while loading", () => {
  const rooms = [room];
  expect(withRoomMention(rooms, "room_elsewhere", false)).toBe(rooms);
  expect(withRoomMention(null, "room_a", false)).toBeNull();
});
