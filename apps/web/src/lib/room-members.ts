import type { RoomEvent, RoomResponse } from "@agora/contracts";

type Member = RoomResponse["members"][number];
/**
 * A member as the Room opened with them; one read before #310 has no status, and is active. #1203: one read before it
 * has no photo version, and shows the initials.
 */
export type OpenedMember = Omit<Member, "status" | "photoVersion"> & {
  status?: Member["status"];
  photoVersion?: Member["photoVersion"];
};
type Agent = RoomResponse["agents"][number];

/**
 * Who is in the Room and with which role: the members the Room opened with, then each change of members of the log
 * in seq order. The log is contiguous from the first event shown, and the members were read before it, so a change
 * the list already reflects is applied again with the same result: each person ends as their last change says.
 * The order is the Room's (seq), never the order in which answers of the API arrive. #310: a suspension marks the
 * member and a return unmarks them; neither changes the role, which a suspended admin gets back on return (#3, P8).
 */
export function membersAfter(opened: OpenedMember[], events: RoomEvent[]): Member[] {
  // ADR-0137: who the Room opened with keeps that photo version if they leave and come back; the log carries none.
  const openedPhotos = new Map(opened.map((member) => [member.userId, member.photoVersion ?? null]));
  let members: Member[] = opened.map((member) => ({
    ...member,
    status: member.status ?? "active",
    photoVersion: member.photoVersion ?? null,
  }));
  for (const event of events) {
    if (
      event.type === "message.posted" ||
      event.type === "reaction.changed" ||
      event.type === "room.renamed" ||
      event.type === "room.archived" ||
      event.type === "room.restored" ||
      event.type === "run.state_changed" ||
      event.type === "run.dismissed" ||
      event.type === "run.messages_read"
    )
      continue;
    if (
      event.type === "agent.added" ||
      event.type === "agent.removed" ||
      event.type === "agent.suspended" ||
      event.type === "agent.reinstated"
    )
      continue;
    if (event.type === "collection.added" || event.type === "collection.removed") continue;
    // #386: an approval and its action change no member; #387, nor a request a stop cancelled.
    if (
      event.type === "approval.requested" ||
      event.type === "approval.approved" ||
      event.type === "approval.declined" ||
      event.type === "approval.expired" ||
      event.type === "action.finished" ||
      event.type === "approval.cancelled" ||
      event.type === "creation.proposed" ||
      event.type === "creation.completed" ||
      event.type === "creation.declined" ||
      event.type === "memory.confirmed" ||
      event.type === "memory.admitted" ||
      event.type === "memory.contested" ||
      event.type === "memory.conflicted" ||
      event.type === "memory.superseded" ||
      event.type === "memory.retracted" ||
      event.type === "memory.erased" ||
      // #1043: a call changes no member.
      event.type === "call.started" ||
      event.type === "call.utterance" ||
      event.type === "call.ended" ||
      event.type === "call.transcription_paused" ||
      event.type === "call.nothing_to_summarize" ||
      event.type === "call.out_of_credits" ||
      event.type === "call.agents_idle" ||
      // #1405: a request for a Tool changes no member.
      event.type === "tool_request.created" ||
      event.type === "tool_request.accepted" ||
      event.type === "tool_request.declined"
    )
      continue;
    const { userId, name } = event.payload;
    if (event.type === "member.removed") {
      members = members.filter((member) => member.userId !== userId);
      continue;
    }
    if (event.type === "member.suspended" || event.type === "member.reinstated") {
      const status = event.type === "member.suspended" ? "suspended" : "active";
      members = members.map((member) => (member.userId === userId ? { ...member, status } : member));
      continue;
    }
    const role = event.type === "member.promoted" ? "admin" : "member";
    members = members.some((member) => member.userId === userId)
      ? members.map((member) => (member.userId === userId ? { ...member, role } : member))
      : // The event names the person but not their photo: the one the Room opened with, or none until it is read again.
        [...members, { userId, name, photoVersion: openedPhotos.get(userId) ?? null, role, status: "active" }];
  }
  return members;
}

/**
 * The agents in the Room (#17), the same way: those it opened with, then each `agent.added` and `agent.removed` in
 * seq order. The log holds adds older than the opening, with the name the agent had then; an agent the Room opened
 * with comes back as the opening says, its name and whether it is archived now. The catalog's changes do not go
 * through the Room's log, so a rename or an archive after the opening shows on the next opening. #757: a suspended agent
 * leaves the list, which is what can be mentioned, as the Room's opening leaves it out; back, it returns.
 */
export function agentsAfter(opened: Agent[], events: RoomEvent[]): Agent[] {
  const now = new Map(opened.map((agent) => [agent.agentId, agent]));
  let agents = opened;
  for (const event of events) {
    if (event.type === "agent.removed" || event.type === "agent.suspended") {
      agents = agents.filter((agent) => agent.agentId !== event.payload.agentId);
    }
    if (
      (event.type === "agent.added" || event.type === "agent.reinstated") &&
      !agents.some((agent) => agent.agentId === event.payload.agentId)
    ) {
      const { agentId, name } = event.payload;
      agents = [...agents, now.get(agentId) ?? { agentId, name, archived: false }];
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

/**
 * #441: whether the Room is archived: as it opened, then as the last archive or restore of the log says (#439). The
 * last one in the log is the latest, whether it happened before the Room was read or after.
 */
export function archivedAfter(opened: boolean, events: RoomEvent[]): boolean {
  const last = events.findLast((event) => event.type === "room.archived" || event.type === "room.restored");
  return last === undefined ? opened : last.type === "room.archived";
}
