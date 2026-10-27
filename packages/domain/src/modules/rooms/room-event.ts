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

/** Who a message mentions (#17), by id: an agent of the Room or a person of it. */
export type Mention = { type: "agent" | "user"; id: string };
/** Where a mention sits in the text, from `start` up to `end` (exclusive). */
export type MentionSpan = Mention & { start: number; end: number };

/**
 * #250: a source an agent's reply cites, numbered in the order of its first mark in the text, which points at it as
 * `:cite[n]`. It keeps the chunk the run's search returned (`snippet`), as the source said it then. Ids are bare.
 */
export type MessageCitation = {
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
type CollectionChange = {
  type: CollectionChangeType;
  payload: { collectionId: string; name: string; permissionsVersion?: number };
};

/** An admin renamed the Room (#115): its name from this event on. */
type RoomRenamed = { type: "room.renamed"; payload: { name: string } };

/**
 * Where a run of an agent is (#18): asked for, generating, finished; or, posting nothing, stopped at one of its limits
 * or failed (#20); or cancelled while it worked, with what it had written posted, if anything (#37).
 */
export type RunStatus = "queued" | "working" | "awaiting_approval" | "done" | "failed" | "limit_reached" | "cancelled";

const RUN_LIMITS = ["step_limit", "active_time_limit", "cost_limit"] as const;
// #305: `permissions_changed`, the Room's permissions changed through every redo of the reply. #308: `held_by_gate`, the
// reply still cited a document outside the Room's slices after every redo.
const RUN_FAILURES = [
  "model_unavailable",
  "model_refused",
  "timeout",
  "unexpected_error",
  "permissions_changed",
  "held_by_gate",
] as const;
const RUN_CANCELLATIONS = ["partial_posted", "nothing_posted"] as const;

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
    | (RunPayload & { status: "failed"; requestedBy: string })
    | (RunPayload & { status: "cancelled"; reason: RunCancellation; requestedBy: string });
};

/** A person dismissed, for everyone in the Room, the line of a run that stopped or failed (#20). */
type RunDismissed = { type: "run.dismissed"; payload: { runId: string; agentId: string } };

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
    operation: string;
    args: Record<string, unknown>;
    expiresAt: string;
  };
};

/** #386: a person decided the request, or it expired. */
type ApprovalDecisionType = "approval.approved" | "approval.declined" | "approval.expired";
type ApprovalDecided<T extends ApprovalDecisionType> = { type: T; payload: { approvalId: string; runId: string } };

/** #386: how an approved action ended; its state, never what the Tool answered. */
export type ActionStatus = "executed" | "failed" | "interrupted" | "not_allowed";
type ActionFinished = { type: "action.finished"; payload: { approvalId: string; runId: string; status: ActionStatus } };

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
      payload: {
        text: string;
        mentions?: Mention[];
        mentionSpans?: MentionSpan[];
        replyToSeq?: number;
        citations?: MessageCitation[];
        requestedBy?: string;
      };
    }
  | MemberChange
  | MemberAccessChange
  | AgentChange
  | CollectionChange
  | RoomRenamed
  | RunStateChanged
  | RunDismissed
  | ApprovalRequested
  | ApprovalDecided<"approval.approved">
  | ApprovalDecided<"approval.declined">
  | ApprovalDecided<"approval.expired">
  | ActionFinished;

export type NewRoomEvent = RoomEventBody & {
  roomId: string;
  /** Generated by whoever sends the event: sending it again returns the stored event (ADR-0010). */
  eventId: string;
  author: RoomEventAuthor;
};

export type RoomEvent = RoomEventBody & { seq: number; eventId: string; author: RoomEventAuthor; createdAt: Date };
