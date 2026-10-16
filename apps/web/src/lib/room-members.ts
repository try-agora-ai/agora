import type { RoomEvent, RoomResponse } from "@agora/contracts";

type Member = RoomResponse["members"][number];

/**
 * Who is in the Room and with which role: the members the Room opened with, then each change of members of the log
 * in seq order. The log is contiguous from the first event shown, and the members were read before it, so a change
 * the list already reflects is applied again with the same result: each person ends as their last change says.
 * The order is the Room's (seq), never the order in which answers of the API arrive.
 */
export function membersAfter(opened: Member[], events: RoomEvent[]): Member[] {
  let members = opened;
  for (const event of events) {
    if (event.type === "message.posted" || event.type === "room.renamed" || event.type === "run.state_changed")
      continue;
    const { userId, name } = event.payload;
    if (event.type === "member.removed") {
      members = members.filter((member) => member.userId !== userId);
      continue;
    }
    const role = event.type === "member.promoted" ? "admin" : "member";
    members = members.some((member) => member.userId === userId)
      ? members.map((member) => (member.userId === userId ? { ...member, role } : member))
      : [...members, { userId, name, role }];
  }
  return members;
}

/**
 * The Room's name: the one it opened with, then the last rename of the log (#115). The last rename in the log is
 * the latest one, whether it happened before the Room was read or after.
 */
export function nameAfter(opened: string, events: RoomEvent[]): string {
  const renamed = events.findLast(
    (event): event is Extract<RoomEvent, { type: "room.renamed" }> => event.type === "room.renamed",
  );
  return renamed?.payload.name ?? opened;
}
