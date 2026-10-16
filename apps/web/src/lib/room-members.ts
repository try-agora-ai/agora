import type { RoomEvent, RoomResponse } from "@agora/contracts";

type Member = RoomResponse["members"][number];
type Agent = RoomResponse["agents"][number];

/**
 * Who is in the Room and with which role: the members the Room opened with, then each change of members of the log
 * in seq order. The log is contiguous from the first event shown, and the members were read before it, so a change
 * the list already reflects is applied again with the same result: each person ends as their last change says.
 * The order is the Room's (seq), never the order in which answers of the API arrive.
 */
export function membersAfter(opened: Member[], events: RoomEvent[]): Member[] {
  let members = opened;
  for (const event of events) {
    if (event.type === "message.posted" || event.type === "room.renamed") continue;
    if (event.type === "agent.added" || event.type === "agent.removed") continue;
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
 * The agents in the Room (#17), the same way: those it opened with, then each `agent.added` and `agent.removed` in
 * seq order. Whether one is archived comes from the opening; the catalog's changes do not go through the Room's log.
 */
export function agentsAfter(opened: Agent[], events: RoomEvent[]): Agent[] {
  let agents = opened;
  for (const event of events) {
    if (event.type === "agent.removed") agents = agents.filter((agent) => agent.agentId !== event.payload.agentId);
    if (event.type === "agent.added" && !agents.some((agent) => agent.agentId === event.payload.agentId)) {
      agents = [...agents, { agentId: event.payload.agentId, name: event.payload.name, archived: false }];
    }
  }
  return agents;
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
