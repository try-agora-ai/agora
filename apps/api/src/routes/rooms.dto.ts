import {
  fromPublicId,
  type RoomCreatedResponse,
  type RoomEvent as RoomEventDto,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import type { Mention, RoomDetail, RoomEvent, RoomView } from "@agora/domain";

export const toRoomSummaryDto = (room: RoomView): RoomCreatedResponse => ({
  id: toPublicId("room", room.id),
  name: room.name,
  createdAt: room.createdAt.toISOString(),
});

export const toRoomDto = (room: RoomDetail): RoomResponse => ({
  ...toRoomSummaryDto(room),
  members: room.members.map((member) => ({
    userId: toPublicId("user", member.userId),
    name: member.name,
    role: member.role,
  })),
  agents: room.agents.map((agent) => ({
    agentId: toPublicId("agent", agent.agentId),
    name: agent.name,
    archived: agent.archived,
  })),
});

export const toMentionDto = <M extends Mention>(mention: M): M => ({
  ...mention,
  id: toPublicId(mention.type, mention.id),
});

/** The database form of a mention; `undefined` when its id is not of its type. */
export function fromMentionDto<M extends { type: Mention["type"]; id: string }>(mention: M): M | undefined {
  const id = fromPublicId(mention.type, mention.id);
  return id === undefined ? undefined : { ...mention, id };
}

export function toRoomEventDto(event: RoomEvent): RoomEventDto {
  const header = { seq: event.seq, eventId: event.eventId, createdAt: event.createdAt.toISOString() };
  if (event.type === "run.state_changed") {
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        runId: toPublicId("run", event.payload.runId),
        agentId: toPublicId("agent", event.payload.agentId),
        status: event.payload.status,
        triggerSeq: event.payload.triggerSeq,
      },
    };
  }
  // Every other event is written by a person.
  if (event.author.type !== "user") throw new Error(`A ${event.type} event has no person as its author`);
  const base = { ...header, author: { type: event.author.type, id: toPublicId("user", event.author.id) } };
  switch (event.type) {
    case "message.posted": {
      const { text, mentions, mentionSpans } = event.payload;
      // A message without mentions answers only its text, as before #17.
      if (mentions === undefined) return { ...base, type: event.type, payload: { text } };
      return {
        ...base,
        type: event.type,
        payload: { text, mentions: mentions.map(toMentionDto), mentionSpans: (mentionSpans ?? []).map(toMentionDto) },
      };
    }
    case "room.renamed":
      return { ...base, type: event.type, payload: { name: event.payload.name } };
    case "agent.added":
    case "agent.removed":
      return {
        ...base,
        type: event.type,
        payload: { agentId: toPublicId("agent", event.payload.agentId), name: event.payload.name },
      };
    default:
      return {
        ...base,
        type: event.type,
        payload: { userId: toPublicId("user", event.payload.userId), name: event.payload.name },
      };
  }
}
