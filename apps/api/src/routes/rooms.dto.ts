import {
  fromPublicId,
  type RoomCreatedResponse,
  type RoomEvent as RoomEventDto,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import type { Mention, MessageCitation, RoomDetail, RoomEvent, RoomView } from "@agora/domain";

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
    photoVersion: member.photoVersion,
    role: member.role,
    status: member.status,
  })),
  agents: room.agents.map((agent) => ({
    agentId: toPublicId("agent", agent.agentId),
    name: agent.name,
    archived: agent.archived,
  })),
  lastSeq: room.lastSeq,
  canRename: room.canRename,
  canManageMembers: room.canManageMembers,
  canManageAgents: room.canManageAgents,
  archived: room.archived,
  canArchive: room.canArchive,
  canRestore: room.canRestore,
  canMarkMemory: room.canMarkMemory,
  canStartCall: room.canStartCall,
  canBringAgentToMeeting: room.canBringAgentToMeeting,
  turnTaking: room.turnTaking,
  canChangeTurnTaking: room.canChangeTurnTaking,
});

export const toMentionDto = <M extends Mention>(mention: M): M => ({
  ...mention,
  id: toPublicId(mention.type, mention.id),
});

type CitationDto = NonNullable<Extract<RoomEventDto, { type: "message.posted" }>["payload"]["citations"]>[number];

/** #250: a citation of an agent's reply, in the ids of the API; a page with its address, a file with its id. */
function toCitationDto(citation: MessageCitation): CitationDto {
  if (citation.sourceKind === "room_memory")
    return {
      number: citation.number,
      sourceKind: citation.sourceKind,
      kind: citation.kind,
      title: citation.title,
      snippet: citation.snippet,
      workspaceId: toPublicId("workspace", citation.workspaceId),
      roomId: toPublicId("room", citation.roomId),
      memoryId: toPublicId("memory", citation.memoryId),
      versionId: toPublicId("memory", citation.versionId),
      recordedAt: citation.recordedAt,
      validFrom: citation.validFrom,
      validTo: citation.validTo,
      ...(citation.asOf !== undefined && { asOf: citation.asOf }),
      ...(citation.asOfBasis !== undefined && { asOfBasis: citation.asOfBasis }),
      ...(citation.supersededAt !== undefined && { supersededAt: citation.supersededAt }),
      status: citation.status,
      confirmedBy: citation.confirmedBy ? toPublicId("user", citation.confirmedBy) : null,
      sources: citation.sources.map((source) => ({ seq: source.seq, at: source.at })),
    };
  const base = {
    number: citation.number,
    title: citation.title,
    snippet: citation.snippet,
    documentId: citation.documentId,
    dataSourceId: toPublicId("dataSource", citation.dataSourceId),
  };
  if (citation.sourceKind === "file") {
    return {
      ...base,
      sourceKind: "file",
      fileId: citation.fileId === null ? null : toPublicId("file", citation.fileId),
    };
  }
  return { ...base, sourceKind: citation.sourceKind, sourceUrl: citation.sourceUrl };
}

/** The database form of a mention; `undefined` when its id is not of its type. */
export function fromMentionDto<M extends { type: Mention["type"]; id: string }>(mention: M): M | undefined {
  const id = fromPublicId(mention.type, mention.id);
  return id === undefined ? undefined : { ...mention, id };
}

export function toRoomEventDto(event: RoomEvent): RoomEventDto {
  const header = { seq: event.seq, eventId: event.eventId, createdAt: event.createdAt.toISOString() };
  if (event.type === "reaction.changed") {
    if (event.author.type === "system") throw new Error("A reaction has a system author");
    return {
      ...header,
      type: event.type,
      author:
        event.author.type === "user"
          ? { type: "user", id: toPublicId("user", event.author.id) }
          : { type: "agent", id: toPublicId("agent", event.author.id) },
      payload: { messageSeq: event.payload.messageSeq, emoji: event.payload.emoji },
    };
  }
  if (event.type === "run.state_changed") {
    const { payload } = event;
    const run = {
      runId: toPublicId("run", payload.runId),
      agentId: toPublicId("agent", payload.agentId),
      triggerSeq: payload.triggerSeq,
    };
    const system = { ...header, type: event.type, author: { type: "system" } } as const;
    // #20, #37: a run that stopped, failed or was cancelled says who asked for it; one that stopped, at which limit,
    // and a cancelled one what it left, but never why a run failed (ADR-0040).
    switch (payload.status) {
      case "limit_reached":
        return {
          ...system,
          payload: {
            ...run,
            status: payload.status,
            reason: payload.reason,
            requestedBy: toPublicId("user", payload.requestedBy),
          },
        };
      case "failed":
        return {
          ...system,
          payload: {
            ...run,
            status: payload.status,
            requestedBy: toPublicId("user", payload.requestedBy),
            // #1157: only that Agora could not authenticate with the model's provider (ADR-0040, amended).
            ...(payload.cause !== undefined && { cause: payload.cause }),
          },
        };
      case "cancelled": {
        const cancelled = { ...run, status: payload.status, requestedBy: toPublicId("user", payload.requestedBy) };
        // #387: who stopped it, and what it had done in other tools by then.
        if (payload.reason === "stopped") {
          const actions = payload.actions.map((action) => ({
            approvalId: toPublicId("approval", action.approvalId),
            toolName: action.toolName,
            operation: action.operation,
          }));
          const stoppedBy = toPublicId("user", payload.stoppedBy);
          return { ...system, payload: { ...cancelled, reason: payload.reason, stoppedBy, actions } };
        }
        if (payload.reason === "removed_from_queue") {
          const stoppedBy = toPublicId("user", payload.stoppedBy);
          return { ...system, payload: { ...cancelled, reason: payload.reason, stoppedBy } };
        }
        return { ...system, payload: { ...cancelled, reason: payload.reason } };
      }
      case "queued":
        // #233: a run launched again by "Try again" says which run it repeats.
        return payload.retryOf === undefined
          ? { ...system, payload: { ...run, status: payload.status } }
          : { ...system, payload: { ...run, status: payload.status, retryOf: toPublicId("run", payload.retryOf) } };
      default:
        return { ...system, payload: { ...run, status: payload.status } };
    }
  }
  if (event.type === "message.posted") {
    if (event.author.type === "system") throw new Error("A message has the system as its author");
    const author = { type: event.author.type, id: toPublicId(event.author.type, event.author.id) };
    const { text, mentions, mentionSpans, replyToSeq } = event.payload;
    // #19: the reply of an agent's run, with the seq of the request; it mentions no one. #250: and its citations.
    if (replyToSeq !== undefined) {
      const { citations, agentVersion } = event.payload;
      // #435: the version of the agent that wrote it, when the reply was written with it.
      const reply = { text, replyToSeq, ...(agentVersion !== undefined && { agentVersion }) };
      if (citations === undefined) return { ...header, type: event.type, author, payload: reply };
      return { ...header, type: event.type, author, payload: { ...reply, citations: citations.map(toCitationDto) } };
    }
    // #709: a message sent with files answers them, with its mentions when it has them.
    const { attachments } = event.payload;
    if (attachments !== undefined) {
      return {
        ...header,
        type: event.type,
        author,
        payload: {
          text,
          ...(mentions !== undefined && { mentions: mentions.map(toMentionDto) }),
          ...(mentionSpans !== undefined && { mentionSpans: mentionSpans.map(toMentionDto) }),
          attachments: attachments.map(({ id, name, kind, sizeBytes }) => ({
            id: toPublicId("file", id),
            name,
            kind,
            sizeBytes,
          })),
        },
      };
    }
    // ADR-0123: a Routine's request says which Routine sent it, in its creator's name.
    const { routine } = event.payload;
    const mark = routine && { routine: { id: toPublicId("routine", routine.id), name: routine.name } };
    // A message without mentions answers only its text, as before #17.
    if (mentions === undefined) return { ...header, type: event.type, author, payload: { text, ...mark } };
    return {
      ...header,
      type: event.type,
      author,
      payload: {
        text,
        mentions: mentions.map(toMentionDto),
        mentionSpans: (mentionSpans ?? []).map(toMentionDto),
        ...mark,
      },
    };
  }
  // #304: a suspension or a return, by who changed the access, or by the system for the reconciliation.
  if (event.type === "member.suspended" || event.type === "member.reinstated") {
    if (event.author.type === "agent") throw new Error(`A ${event.type} event has an agent as its author`);
    const author =
      event.author.type === "system"
        ? { type: "system" as const }
        : { type: event.author.type, id: toPublicId("user", event.author.id) };
    const { userId, name, collections } = event.payload;
    return {
      ...header,
      type: event.type,
      author,
      payload: {
        userId: toPublicId("user", userId),
        name,
        collections: collections.map((one) => ({
          collectionId: toPublicId("collection", one.collectionId),
          name: one.name,
        })),
      },
    };
  }
  // #386: the request of an agent's run for a write of a Tool, whole (P3), and what the system writes of it.
  if (event.type === "approval.requested") {
    if (event.author.type !== "agent") throw new Error("An approval.requested event has no agent as its author");
    const { payload } = event;
    return {
      ...header,
      type: event.type,
      author: { type: event.author.type, id: toPublicId("agent", event.author.id) },
      payload: {
        approvalId: toPublicId("approval", payload.approvalId),
        runId: toPublicId("run", payload.runId),
        requestedBy: toPublicId("user", payload.requestedBy),
        toolId: toPublicId("tool", payload.toolId),
        toolName: payload.toolName,
        ...(payload.toolAccountName === undefined ? {} : { toolAccountName: payload.toolAccountName }),
        operation: payload.operation,
        args: payload.args,
        expiresAt: payload.expiresAt,
        ...(payload.accountOwner === undefined ? {} : { accountOwner: toPublicId("user", payload.accountOwner) }),
        ...(payload.needsAccount && { needsAccount: true as const }),
        ...(payload.toolServer === undefined ? {} : { toolServer: payload.toolServer }),
        ...(payload.rule === undefined
          ? {}
          : {
              rule: {
                ruleId: toPublicId("approvalRule", payload.rule.ruleId),
                createdBy: toPublicId("user", payload.rule.createdBy),
              },
            }),
      },
    };
  }
  // #848: what Metis proposed in the conversation, with the ids of the API.
  if (event.type === "creation.proposed") {
    if (event.author.type !== "agent") throw new Error("A creation.proposed event has no agent as its author");
    const { proposalId, proposal } = event.payload;
    return {
      ...header,
      type: event.type,
      author: { type: event.author.type, id: toPublicId("agent", event.author.id) },
      payload: {
        proposalId: toPublicId("proposal", proposalId),
        proposal: {
          ...proposal,
          tools: proposal.tools.map((tool) => ({ id: toPublicId("tool", tool.id), name: tool.name })),
        },
      },
    };
  }
  // #1405: ids only; the card reads the Tool and the reason through GET /tool-requests/room/:roomId.
  if (event.type === "tool_request.created") {
    if (event.author.type !== "system") throw new Error("A tool_request.created event has no system as its author");
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        toolRequestId: toPublicId("toolRequest", event.payload.toolRequestId),
        agentId: toPublicId("agent", event.payload.agentId),
      },
    };
  }
  if (event.type === "tool_request.accepted" || event.type === "tool_request.declined") {
    if (event.author.type !== "system") throw new Error(`A ${event.type} event has no system as its author`);
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        toolRequestId: toPublicId("toolRequest", event.payload.toolRequestId),
        decidedBy: toPublicId("user", event.payload.decidedBy),
      },
    };
  }
  if (event.type === "creation.completed" || event.type === "creation.declined") {
    if (event.author.type !== "system") throw new Error(`A ${event.type} event has no system as its author`);
    const decision = {
      proposalId: toPublicId("proposal", event.payload.proposalId),
      decidedBy: toPublicId("user", event.payload.decidedBy),
    };
    return event.type === "creation.declined"
      ? { ...header, type: event.type, author: { type: "system" }, payload: decision }
      : {
          ...header,
          type: event.type,
          author: { type: "system" },
          payload: {
            ...decision,
            item: { ...event.payload.item, id: toPublicId("skill", event.payload.item.id) },
          },
        };
  }
  // #387: the request of a run a person stopped, no longer needed, and who stopped the run.
  if (event.type === "approval.cancelled") {
    if (event.author.type !== "system") throw new Error("An approval.cancelled event has no system as its author");
    const { payload } = event;
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        approvalId: toPublicId("approval", payload.approvalId),
        runId: toPublicId("run", payload.runId),
        stoppedBy: toPublicId("user", payload.stoppedBy),
      },
    };
  }
  if (event.type === "approval.expired" || event.type === "action.finished") {
    if (event.author.type !== "system") throw new Error(`A ${event.type} event has no system as its author`);
    const ids = {
      approvalId: toPublicId("approval", event.payload.approvalId),
      runId: toPublicId("run", event.payload.runId),
    };
    return event.type === "approval.expired"
      ? { ...header, type: event.type, author: { type: "system" }, payload: ids }
      : {
          ...header,
          type: event.type,
          author: { type: "system" },
          payload: { ...ids, status: event.payload.status, toolCalled: event.payload.toolCalled },
        };
  }
  // ADR-0116: system admissions do not borrow a person's identity; every memory event carries ids only.
  if (event.type === "memory.confirmed" || event.type === "memory.admitted") {
    const payload = {
      memoryId: toPublicId("memory", event.payload.memoryId),
      kind: event.payload.kind,
      sourceSeqs: event.payload.sourceSeqs,
      ...(event.payload.supersedesId === undefined
        ? {}
        : { supersedesId: toPublicId("memory", event.payload.supersedesId) }),
    };
    if (event.type === "memory.admitted") {
      if (event.author.type !== "system") throw new Error("A memory.admitted event has no system author");
      return { ...header, type: event.type, author: { type: "system" }, payload };
    }
    if (event.author.type !== "user") throw new Error("A memory.confirmed event has no human author");
    return { ...header, type: event.type, author: { type: "user", id: toPublicId("user", event.author.id) }, payload };
  }
  if (
    event.type === "memory.superseded" ||
    event.type === "memory.retracted" ||
    event.type === "memory.erased" ||
    event.type === "memory.contested" ||
    event.type === "memory.conflicted"
  ) {
    if (event.author.type === "agent") throw new Error("An agent cannot change Room memory");
    const author =
      event.author.type === "system"
        ? { type: "system" as const }
        : { type: "user" as const, id: toPublicId("user", event.author.id) };
    return {
      ...header,
      type: event.type,
      author,
      payload: { memoryId: toPublicId("memory", event.payload.memoryId), kind: event.payload.kind },
    };
  }
  // #1043: a line spoken in a call, written by the system, and the end of a call, by a person or the system.
  if (event.type === "call.utterance") {
    if (event.author.type !== "system") throw new Error("A call.utterance event has no system author");
    const { speaker } = event.payload;
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        callId: toPublicId("call", event.payload.callId),
        speaker: {
          name: speaker.name,
          ...(speaker.userId === undefined ? {} : { userId: toPublicId("user", speaker.userId) }),
        },
        text: event.payload.text,
        durationMs: event.payload.durationMs,
      },
    };
  }
  if (event.type === "call.ended") {
    if (event.author.type === "agent") throw new Error("An agent cannot end a call");
    const author =
      event.author.type === "system"
        ? { type: "system" as const }
        : { type: "user" as const, id: toPublicId("user", event.author.id) };
    // #1243 (ADR-0144): the end's `reason` is kept in the log, but leaves the API only once every web bundle in use
    // reads it: a tab on an older bundle validates this payload strictly, and would drop the event.
    return { ...header, type: event.type, author, payload: { callId: toPublicId("call", event.payload.callId) } };
  }
  // #1370 (ADR-0165): no one spoke in the call for `idleMinutes`, and the agents left; written by the system.
  if (event.type === "call.agents_idle") {
    if (event.author.type !== "system") throw new Error(`A ${event.type} event has no system author`);
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: { callId: toPublicId("call", event.payload.callId), idleMinutes: event.payload.idleMinutes },
    };
  }
  // #1255: the transcription of an external meeting's call paused at someone's request; #1278: a call that ended with
  // no line has nothing to summarize; #1339: the workspace ran out of credits during the call. The system writes them.
  if (
    event.type === "call.transcription_paused" ||
    event.type === "call.nothing_to_summarize" ||
    event.type === "call.out_of_credits"
  ) {
    if (event.author.type !== "system") throw new Error(`A ${event.type} event has no system author`);
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: { callId: toPublicId("call", event.payload.callId) },
    };
  }
  // ADR-0122: the receipt of the messages a run read at a step; the system writes it.
  if (event.type === "run.messages_read") {
    if (event.author.type !== "system") throw new Error("A run.messages_read event has no system as its author");
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        runId: toPublicId("run", event.payload.runId),
        agentId: toPublicId("agent", event.payload.agentId),
        messageSeqs: event.payload.messageSeqs,
      },
    };
  }
  // #758 (ADR-0082): the system removed a link an admin made before the knowledge moved to the agents.
  if (event.type === "collection.removed" && event.author.type === "system") {
    if (event.payload.reason === undefined || event.payload.permissionsVersion === undefined) {
      throw new Error("A collection.removed of the system has no reason or version");
    }
    return {
      ...header,
      type: event.type,
      author: { type: "system" },
      payload: {
        collectionId: toPublicId("collection", event.payload.collectionId),
        name: event.payload.name,
        permissionsVersion: event.payload.permissionsVersion,
        reason: event.payload.reason,
      },
    };
  }
  // Every other event is written by a person.
  if (event.author.type !== "user") throw new Error(`A ${event.type} event has no person as its author`);
  const base = { ...header, author: { type: event.author.type, id: toPublicId("user", event.author.id) } };
  switch (event.type) {
    // #757: an agent suspended or back, by who changed its knowledge or the access.
    case "agent.reinstated":
      return {
        ...base,
        type: event.type,
        payload: { agentId: toPublicId("agent", event.payload.agentId), name: event.payload.name },
      };
    case "agent.suspended": {
      // ADR-0082: the domain names to each person only what they read and counts the rest. An event that did not go
      // through that reading names nothing.
      const hidden = event.payload.hiddenCollectionCount;
      const named = hidden === undefined ? [] : event.payload.collections;
      return {
        ...base,
        type: event.type,
        payload: {
          agentId: toPublicId("agent", event.payload.agentId),
          name: event.payload.name,
          collections: named.map((one) => ({
            collectionId: toPublicId("collection", one.collectionId),
            name: one.name,
          })),
          userIds: event.payload.userIds.map((userId) => toPublicId("user", userId)),
          hiddenCollectionCount: hidden ?? event.payload.collections.length,
        },
      };
    }
    case "room.renamed":
      return { ...base, type: event.type, payload: { name: event.payload.name } };
    case "call.started":
      return {
        ...base,
        type: event.type,
        payload: {
          callId: toPublicId("call", event.payload.callId),
          agentIds: event.payload.agentIds.map((agentId) => toPublicId("agent", agentId)),
          platform: event.payload.platform,
        },
      };
    case "room.archived":
      // #440: what the archive cancelled, by count; absent from an archive of #439, and from its JSON.
      return { ...base, type: event.type, payload: { cancelled: event.payload.cancelled } };
    case "room.restored":
      return { ...base, type: event.type, payload: {} };
    case "run.dismissed":
      return {
        ...base,
        type: event.type,
        payload: { runId: toPublicId("run", event.payload.runId), agentId: toPublicId("agent", event.payload.agentId) },
      };
    case "approval.approved": {
      const { rule } = event.payload;
      return {
        ...base,
        type: event.type,
        payload: {
          approvalId: toPublicId("approval", event.payload.approvalId),
          runId: toPublicId("run", event.payload.runId),
          // ADR-0119: the standing rule the approval made, and where it applies.
          ...(rule ? { rule: { ruleId: toPublicId("approvalRule", rule.ruleId), scope: rule.scope } } : {}),
        },
      };
    }
    case "approval.declined":
      return {
        ...base,
        type: event.type,
        payload: {
          approvalId: toPublicId("approval", event.payload.approvalId),
          runId: toPublicId("run", event.payload.runId),
          ...(event.payload.reason === undefined ? {} : { reason: event.payload.reason }),
        },
      };
    case "agent.added":
    case "agent.removed":
      return {
        ...base,
        type: event.type,
        payload: { agentId: toPublicId("agent", event.payload.agentId), name: event.payload.name },
      };
    case "collection.added":
    case "collection.removed":
      return {
        ...base,
        type: event.type,
        payload: {
          collectionId: toPublicId("collection", event.payload.collectionId),
          name: event.payload.name,
          ...(event.payload.permissionsVersion === undefined
            ? {}
            : { permissionsVersion: event.payload.permissionsVersion }),
          // #754: the agent that brought it in or took it out; an admin's link has none.
          ...(event.payload.agentId === undefined ? {} : { agentId: toPublicId("agent", event.payload.agentId) }),
        },
      };
    default:
      return {
        ...base,
        type: event.type,
        payload: { userId: toPublicId("user", event.payload.userId), name: event.payload.name },
      };
  }
}
