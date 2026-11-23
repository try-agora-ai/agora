import type { RoomEvent, RoomResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, fetchRoom } from "@/lib/api.ts";

export type RoomPermissions = Pick<
  RoomResponse,
  | "canRename"
  | "canManageMembers"
  | "canManageAgents"
  | "canArchive"
  | "canRestore"
  | "canMarkMemory"
  | "canStartCall"
  | "canBringAgentToMeeting"
>;

const flagsOf = (room: Partial<RoomPermissions>): RoomPermissions => ({
  canRename: room.canRename ?? false,
  canManageMembers: room.canManageMembers ?? false,
  canManageAgents: room.canManageAgents ?? false,
  canArchive: room.canArchive ?? false,
  canRestore: room.canRestore ?? false,
  canMarkMemory: room.canMarkMemory ?? false,
  canStartCall: room.canStartCall ?? false,
  canBringAgentToMeeting: room.canBringAgentToMeeting ?? false,
});

// A removal or a suspension ends the person's view of the Room instead (#14, #310).
const ROLE_CHANGES = new Set<RoomEvent["type"]>(["member.added", "member.promoted", "member.demoted"]);

/**
 * The seq of the last event of the log that changed the person's role in the Room, if any. #441: or archived or
 * restored the Room, which changes what everyone in it may do.
 */
export const lastPermissionChange = (events: RoomEvent[], userId: string) =>
  events.findLast(
    (event) =>
      event.type === "room.archived" ||
      event.type === "room.restored" ||
      (ROLE_CHANGES.has(event.type) && "userId" in event.payload && event.payload.userId === userId),
  )?.seq;

/**
 * What the person may change in the Room (#420), as the API decides it: read with the Room and read again when the
 * log changes the person's role in it (joined, promoted, demoted), never worked out from the roles here.
 */
export function useRoomPermissions(
  client: ApiClient,
  room: { id: string } & Partial<RoomPermissions>,
  userId: string,
  events: RoomEvent[],
): RoomPermissions {
  const [permissions, setPermissions] = useState(() => flagsOf(room));
  const ownChange = lastPermissionChange(events, userId);
  useEffect(() => {
    if (ownChange === undefined) return;
    const controller = new AbortController();
    void fetchRoom(client, room.id, controller.signal).then((result) => {
      if (result.ok) setPermissions(flagsOf(result.value));
    });
    return () => controller.abort();
  }, [client, room.id, ownChange]);
  return permissions;
}
