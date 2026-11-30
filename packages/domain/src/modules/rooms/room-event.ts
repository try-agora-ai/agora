import type { AttachmentKind, CallEndReason, CallPlatform, MemoryKind, ReactionEmoji } from "@agora/contracts";
import type { RoomMemorySource } from "../memory/index.ts";
/**
 * Who wrote an event: a person, an agent for the reply of its run (#19), or the system for a change of state nobody
 * typed (#18).
 */
export type RoomEventAuthor = { type: "user" | "agent"; id: string } | { type: "system" };

/** A change of the Room's members: who it is about, and their name when it happened (#14). */
export type MemberChangeType = "member.added" | "member.removed" | "member.promoted" | "member.demoted";
type MemberChange = { type: MemberChangeType; payload: { userId: string; name: string } };

/**
 * #304: a member suspended for lacking access to Collections the Room requires, or back once they read all of them;
 * the Collections the person lacks, or those whose grant brought them back, with their names when it happened.
 */
export type MemberAccessChangeType = "member.suspended" | "member.reinstated";
type MemberAccessChange = {
  type: MemberAccessChangeType;
  payload: { userId: string; name: string; collections: Array<{ collectionId: string; name: string }> };
};

/**
 * #757 (ADR-0082): an agent suspended in the Room because these active members do not read these Collections it would
 * bring, with their names when it happened; or back, once they do.
 */
type AgentAccessChange =
  | {
      type: "agent.suspended";
      payload: {
        agentId: string;
        name: string;
        collections: Array<{ collectionId: string; name: string }>;
        userIds: string[];
        /** Set as each person reads the event: how many of the Collections it does not name to them. */
        hiddenCollectionCount?: number;
      };
    }
  | { type: "agent.reinstated"; payload: { agentId: string; name: string } };

/** Who a message mentions (#17), by id: an agent of the Room or a person of it. */
export type Mention = { type: "agent" | "user"; id: string };
/** Where a mention sits in the text, from `start` up to `end` (exclusive). */
export type MentionSpan = Mention & { start: number; end: number };

/**
 * #250: a source an agent's reply cites, numbered in the order of its first mark in the text, which points at it as
 * `:cite[n]`. It keeps the chunk the run's search returned (`snippet`), as the source said it then. Ids are bare.
 */
export type MessageCitation = (RoomMemorySource & { number: number }) | LibraryCitation;

type LibraryCitation = {
  number: number;
  sourceKind: "notion" | "google_drive" | "file";
  title: string;
  /** The document at its source; none for a file sent, which opens through the API by `fileId`. */
  sourceUrl: string | null;
  fileId: string | null;
  snippet: string;
  documentId: string;
  dataSourceId: string;
};

/** An agent put in the Room or taken out of it (#17), with its name when it happened. */
export type AgentChangeType = "agent.added" | "agent.removed";
type AgentChange = { type: AgentChangeType; payload: { agentId: string; name: string } };

/**
 * A Collection an admin linked to the Room or unlinked from it (#248), with its name when it happened, and the
 * version of the Room's permissions it made (#301); the events written before #301 have no version.
 */
export type CollectionChangeType = "collection.added" | "collection.removed";
type CollectionRemovalReason = "knowledge_moved_to_agents";
type CollectionChange = {
  type: CollectionChangeType;
  /**
   * #754 (ADR-0082): `agentId` when an agent brought the Collection in or took it out; never for an admin's link.
   * #758: `reason` only on the removal, by the system, of a link an admin made before the knowledge moved to the agents.
   */
  payload: {
    collectionId: string;
    name: string;
    permissionsVersion?: number;
    agentId?: string;
    reason?: CollectionRemovalReason;
  };
};

/** An admin renamed the Room (#115): its name from this event on. */
type RoomRenamed = { type: "room.renamed"; payload: { name: string } };

/**
 * #439: an admin or an Owner archived the Room, read-only from this event on; an admin restored it. Who is the author.
 * #440: archiving cancelled the Room's unfinished runs and pending approvals, by how many; restoring reopens none.
 */
export type ArchiveCancelled = { runs: number; approvals: number };
type RoomArchiveChange =
  | { type: "room.archived"; payload: { cancelled?: ArchiveCancelled } }
  | { type: "room.restored"; payload: Record<string, never> };

/**
 * Where a run of an agent is (#18): asked for, generating, finished; or, posting nothing, stopped at one of its limits
 * or failed (#20); or cancelled while it worked, with what it had written posted, if anything (#37).
 */
export type RunStatus = "queued" | "working" | "awaiting_approval" | "done" | "failed" | "limit_reached" | "cancelled";

// ADR-0151: `credit_limit`, the workspace ran out of credits, at the Run's admission or before a call to the model.
// #1349 (ADR-0152): `plan_held`, the workspace's plan is held, at the Run's admission.
// #1369 (ADR-0164): `agent_cap`, the agent reached a `hard` credit cap, at the Run's admission.
const RUN_LIMITS = ["step_limit", "active_time_limit", "cost_limit", "credit_limit", "plan_held", "agent_cap"] as const;
// #305: `permissions_changed`, the Room's permissions changed through every redo of the reply. #308: `held_by_gate`, the
// reply still cited a document outside the Room's slices after every redo.
export const RUN_FAILURES = [
  "model_unavailable",
  "model_refused",
  "timeout",
  "unexpected_error",
  "permissions_changed",
  "held_by_gate",
] as const;
const RUN_CANCELLATIONS = ["partial_posted", "nothing_posted"] as const;

/** #1157: the one cause of a failure the Room is told: Agora could not authenticate with the model's provider. */
export type FailureCause = "provider_auth";

/** The limit a run stopped at (#20). */
export type RunLimit = (typeof RUN_LIMITS)[number];

/** Why a run failed (#20): never the provider's words, which may echo the conversation (ADR-0014). */
export type RunFailure = (typeof RUN_FAILURES)[number];

/** What a cancelled run left in the Room (#37): the text it had written, or nothing, when it had written none. */
export type RunCancellation = (typeof RUN_CANCELLATIONS)[number];

export const isRunLimit = (reason: unknown): reason is RunLimit => RUN_LIMITS.some((limit) => limit === reason);

export const isRunFailure = (reason: unknown): reason is RunFailure =>
  RUN_FAILURES.some((failure) => failure === reason);

export const isRunCancellation = (reason: unknown): reason is RunCancellation =>
  RUN_CANCELLATIONS.some((cancellation) => cancellation === reason);

/**
 * #387: a run a person stopped (`stopped`), which posted nothing, or removed from the queue before it started
 * (`removed_from_queue`). Cancelled too, apart from #37's, which say what the run left in the Room.
 */
export type RunStop = "stopped" | "removed_from_queue";

export const isRunStop = (reason: unknown): reason is RunStop =>
  reason === "stopped" || reason === "removed_from_queue";

/** #387: an approved action a stopped run had executed, as its request named it. */
export type StoppedAction = { approvalId: string; toolName: string; operation: string };

type RunPayload = { runId: string; agentId: string; triggerSeq: number };

/**
 * A run changed state (#18); `triggerSeq` is the seq of the message that asked for it. A run that stopped at a limit
 * or failed says who asked for it: they may dismiss the Room's line of it (#20) or try it again (#233). One that
 * stopped at a limit says which, for the Room's sentence of it; why a run failed stays in the run's record, logs and
 * spans, never in the Room (ADR-0040; the events written before still hold it, and it is not read). A cancelled run
 * says what it left, and has a line only when it posted nothing (#37).
 */
type RunStateChanged = {
  type: "run.state_changed";
  payload: // #233: a run launched again by "Try again" says which run it repeats.
    | (RunPayload & { status: "queued"; retryOf?: string })
    // #386: a run paused on a write until it is decided, and working again once it goes on.
    | (RunPayload & { status: "working" | "done" | "awaiting_approval" })
    | (RunPayload & { status: "limit_reached"; reason: RunLimit; requestedBy: string })
    // #1157: `cause`, only when Agora could not authenticate with the model's provider: the Room's line says so, as
    // the one cause of a failure it names (ADR-0040, amended); never the runtime's code.
    | (RunPayload & { status: "failed"; requestedBy: string; cause?: FailureCause })
    | (RunPayload & { status: "cancelled"; reason: RunCancellation; requestedBy: string })
    // #387: who stopped it, and what it had done in other tools by then.
    | (RunPayload & {
        status: "cancelled";
        reason: "stopped";
        requestedBy: string;
        stoppedBy: string;
        actions: StoppedAction[];
      })
    | (RunPayload & { status: "cancelled"; reason: "removed_from_queue"; requestedBy: string; stoppedBy: string });
};

/** A person dismissed, for everyone in the Room, the line of a run that stopped or failed (#20). */
type RunDismissed = { type: "run.dismissed"; payload: { runId: string; agentId: string } };

/** ADR-0122: a working run read, at its next step, the messages sent to it while it worked (steers), by `seq`. */
type RunMessagesRead = {
  type: "run.messages_read";
  payload: { runId: string; agentId: string; messageSeqs: number[] };
};

/**
 * #386: an agent's run asks the Room to approve a write of a Tool, with each argument as it will run: only this event
 * holds them, the approval's row only their hash.
 */
type ApprovalRequested = {
  type: "approval.requested";
  payload: {
    approvalId: string;
    runId: string;
    requestedBy: string;
    toolId: string;
    toolName: string;
    toolAccountName?: string;
    operation: string;
    args: Record<string, unknown>;
    expiresAt: string;
    /** #693 (D2, ADR-0078): the write uses this person's own account, whom alone it is to decide. */
    accountOwner?: string;
    /** #626: the run waits for the account of `accountOwner`, which their connecting gives. */
    needsAccount?: true;
    /** Launch pack: the catalog's id of the Tool's server, for its mark. */
    toolServer?: string;
    /** ADR-0119: a standing rule approved it as it was requested; `createdBy` made the rule. */
    rule?: { ruleId: string; createdBy: string };
    /** ADR-0168: the agent's "Read and write" level ran it without asking; `grantedBy` set the level. */
    byLevel?: { grantedBy: string };
  };
};

/** #386: a person decided the request, or it expired. */
type ApprovalDecisionType = "approval.approved" | "approval.declined" | "approval.expired";
type ApprovalDecided<T extends ApprovalDecisionType> = {
  type: T;
  payload: { approvalId: string; runId: string } & (T extends "approval.approved"
    ? /** ADR-0119: the approval also made a standing rule, for this Room or every Room. */
      { rule?: { ruleId: string; scope: "room" | "everywhere" } }
    : T extends "approval.declined"
      ? /** Launch pack: why, when the person said. */
        { reason?: string }
      : unknown);
};

/** #386: how an approved action ended; its state, never what the Tool answered. */
export type ActionStatus = "executed" | "failed" | "interrupted" | "not_allowed";
/** #493: `toolCalled`, on an interruption whose writer knows whether the Tool was called first. */
type ActionFinished = {
  type: "action.finished";
  payload: { approvalId: string; runId: string; status: ActionStatus; toolCalled?: boolean | undefined };
};

/** #387: the request of a run a person stopped, no longer needed; `stoppedBy`, who stopped the run. */
type ApprovalCancelled = {
  type: "approval.cancelled";
  payload: { approvalId: string; runId: string; stoppedBy: string };
};

/** #709: a file a message went with: its id in the Connectors, and what the Room shows of it. */
type MessageAttachmentRef = { id: string; name: string; kind: AttachmentKind; sizeBytes: number };

/**
 * The events this code writes. A new type is added here in the pull request that first writes it. A message without
 * mentions has only its text, as every message before #17: the log's format only grows.
 */
type RoomEventBody =
  | {
      type: "message.posted";
      // `replyToSeq`: only the reply of an agent's run has it, the seq of the message that asked for it (#19).
      // `citations`: only a reply that cites a source has them (#250). `requestedBy`: who asked for the run, which
      // the reply counts as a mention of (#388); written from #388 on, and read only by the "@" of the list of Rooms.
      // `agentVersion`: the number of the agent's version the run used (#435); written from #435 on.
      payload: {
        text: string;
        mentions?: Mention[];
        mentionSpans?: MentionSpan[];
        replyToSeq?: number;
        citations?: MessageCitation[];
        requestedBy?: string;
        agentVersion?: number;
        // #709: only a message sent with files has them, as the Room shows them; the file stays in the Connectors.
        attachments?: MessageAttachmentRef[];
        // ADR-0123: only a request a Routine sent, in its creator's name, has it: the Routine's bare id and its name.
        routine?: { id: string; name: string };
      };
    }
  | { type: "reaction.changed"; payload: { messageSeq: number; emoji: ReactionEmoji | null } }
  | MemberChange
  | MemberAccessChange
  | AgentAccessChange
  | AgentChange
  | CollectionChange
  | RoomRenamed
  | RoomArchiveChange
  | RunStateChanged
  | RunDismissed
  | RunMessagesRead
  | ApprovalRequested
  | ApprovalDecided<"approval.approved">
  | ApprovalDecided<"approval.declined">
  | ApprovalDecided<"approval.expired">
  | ActionFinished
  | ApprovalCancelled
  | CreationProposal
  | ToolRequestEvent
  | MemoryChange
  | CallEvent;

/**
 * #1043: a call of the Room, inside it or in an external meeting (#1293). The utterance is written by the system: who spoke is in the payload, by the
 * name the call shows, with the person's id when that name is of a member of the Room. The meeting's link stays out.
 */
type CallEvent =
  | { type: "call.started"; payload: { callId: string; agentIds: string[]; platform: CallPlatform } }
  | {
      type: "call.utterance";
      payload: { callId: string; speaker: { name: string; userId?: string }; text: string; durationMs: number };
    }
  | { type: "call.ended"; payload: { callId: string; reason?: CallEndReason } }
  // #1255: the transcription of an external meeting's call paused at someone's request, until the call ends.
  | { type: "call.transcription_paused"; payload: { callId: string } }
  // #1278: the call ended with no line, so the system says there is nothing to summarize.
  | { type: "call.nothing_to_summarize"; payload: { callId: string } }
  // #1339: the workspace ran out of credits during the call; its agents leave 5 minutes later.
  | { type: "call.out_of_credits"; payload: { callId: string } }
  | { type: "call.agents_idle"; payload: { callId: string; idleMinutes: number } };

/**
 * #988 (ADR-0110): an item of the Room's memory confirmed (replacing `supersedesId`, when given), replaced, forgotten or
 * deleted permanently. Ids, the kind and the seqs it came from only: the statement lives in `memory_item`, which
 * Delete permanently can empty, and never in the log, which nothing changes (ADR-0010).
 */
type MemoryChange =
  | {
      type: "memory.confirmed";
      payload: { memoryId: string; kind: MemoryKind; sourceSeqs: number[]; supersedesId?: string };
    }
  | {
      type: "memory.admitted";
      payload: { memoryId: string; kind: MemoryKind; sourceSeqs: number[]; supersedesId?: string };
    }
  | { [T in MemoryLifecycleType]: { type: T; payload: { memoryId: string; kind: MemoryKind } } }[MemoryLifecycleType];

type MemoryLifecycleType =
  | "memory.superseded"
  | "memory.retracted"
  | "memory.erased"
  | "memory.contested"
  | "memory.conflicted";

/** #848: what Metis proposed to create, with its bare ids; the Tools with their names when proposed. */
export type ProposedItem = {
  kind: "skill";
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
  tools: Array<{ id: string; name: string }>;
};

/** #848: the proposal of a personal conversation, whose id is its event's `eventId`, and its one decision. */
type CreationProposal =
  | { type: "creation.proposed"; payload: { proposalId: string; proposal: ProposedItem } }
  | {
      type: "creation.completed";
      payload: { proposalId: string; decidedBy: string; item: { kind: "skill"; id: string; name: string } };
    }
  | { type: "creation.declined"; payload: { proposalId: string; decidedBy: string } };

/**
 * #1405: an agent's request to the Owners for a Tool, and an Owner's decision. Nothing in them: the request is only for
 * who may see it, and records the `seq` of its `created` (`tool_request.room_seq`).
 */
type ToolRequestEvent = {
  type: "tool_request.created" | "tool_request.accepted" | "tool_request.declined";
  payload: Record<string, never>;
};

export type NewRoomEvent = RoomEventBody & {
  roomId: string;
  /** Generated by whoever sends the event: sending it again returns the stored event (ADR-0010). */
  eventId: string;
  author: RoomEventAuthor;
};

export type RoomEvent = RoomEventBody & { seq: number; eventId: string; author: RoomEventAuthor; createdAt: Date };
