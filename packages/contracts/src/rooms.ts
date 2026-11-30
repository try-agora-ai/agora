import { z } from "zod";
import { AttachmentKind } from "./attachments.ts";
import { CallPlatform } from "./calls.ts";
import { CreatedItem, ProposedItem } from "./creation-proposals.ts";
import { PhotoVersion } from "./identity.ts";
import {
  AgentId,
  ApprovalId,
  ApprovalRuleId,
  CallId,
  CollectionId,
  DataSourceId,
  EventId,
  FileId,
  MemoryId,
  ProposalId,
  RoomId,
  RunId,
  ToolId,
  UserId,
  WorkspaceId,
} from "./ids.ts";
import { MemoryKind, StoredMemoryCitation } from "./memory.ts";
import { RoutineMark } from "./routines.ts";

const RoomName = z
  .string()
  .trim()
  .min(1, { error: "Enter a name for the Room." })
  .max(80, { error: "Use at most 80 characters for the Room name." });

export const CreateRoomBody = z.strictObject({ name: RoomName });
export type CreateRoomBody = z.infer<typeof CreateRoomBody>;

/** Body of `PATCH /rooms/:roomId`: an admin renames the Room (#115). `eventId` as in a message. */
export const RenameRoomBody = z.strictObject({ eventId: EventId, name: RoomName });
export type RenameRoomBody = z.infer<typeof RenameRoomBody>;

/**
 * #1328 (ADR-0117): how the Room's agents take a turn uncalled, in its chat and in its calls. `natural`: they answer
 * what is said to them or to the group, as colleagues do; `called_only`: only a mention or their name calls them.
 */
const TurnTaking = z.enum(["natural", "called_only"]);

/** Body and answer of `PUT /rooms/:roomId/turn-taking`: an admin of the Room switches it (#1328). */
export const RoomTurnTakingBody = z.strictObject({ turnTaking: TurnTaking });
export type RoomTurnTakingBody = z.infer<typeof RoomTurnTakingBody>;

/** #1411 (ADR-0171): an admin of a team Room switches whether its lead agent welcomes each person who enters it. */
export const RoomWelcomeBody = z.strictObject({ welcomeNewMembers: z.boolean() });
export type RoomWelcomeBody = z.infer<typeof RoomWelcomeBody>;

export const RoomParam = z.strictObject({ roomId: RoomId });

/** #439: body of `POST /rooms/:roomId/archive` and `…/restore`; `eventId` as in a message, a resend changes nothing. */
export const RoomArchiveBody = z.strictObject({ eventId: EventId });

/** #250: `GET /rooms/:roomId/messages/:seq/citations/:number/file`: the file a citation of the message points at. */
export const CitationFileParam = z.strictObject({
  roomId: RoomId,
  seq: z.coerce.number().int().positive(),
  number: z.coerce.number().int().positive(),
});

/**
 * #285: query of `GET /rooms/:roomId/citations`: the seqs of the agents' replies whose citations to read, comma
 * separated, at most a page of the log (50).
 */
const repliesQuery = () =>
  z.strictObject({
    seqs: z
      .string()
      .regex(/^[1-9]\d{0,15}(,[1-9]\d{0,15}){0,49}$/, { error: "List up to 50 seqs, separated by commas." })
      .transform((seqs) => [...new Set(seqs.split(",").map(Number))]),
  });
export const CitationStatesQuery = repliesQuery();

/**
 * #285: response of `GET /rooms/:roomId/citations`: what each citation of the replies asked for is now, read when
 * asked and never kept in the event. `location`: where the document is (the workspace of Notion, the Google account of
 * Drive), `null` for a file sent. `deletedAtSource`: the document left its source, and the citation opens nothing.
 * `uploadedBy` (#298): the name of who sent a file, null for any other document or when not known. A seq that is not
 * an agent's reply with citations is left out.
 */
export const CitationStatesResponse = z.strictObject({
  messages: z.array(
    z.strictObject({
      seq: z.number().int().positive(),
      citations: z.array(
        z.strictObject({
          number: z.number().int().positive(),
          location: z.string().nullable(),
          deletedAtSource: z.boolean(),
          uploadedBy: z.string().nullable(),
          /** #955: the file is of a Collection's own folder, shown as "Collection files"; false for an older API. */
          inCollectionFolder: z.boolean().default(false),
        }),
      ),
    }),
  ),
});
export type CitationStatesResponse = z.infer<typeof CitationStatesResponse>;

/** #666: query of `GET /rooms/:roomId/replies`: the seqs of the agents' replies whose runs to read, as for citations. */
export const ReplyRunsQuery = repliesQuery();

/**
 * #666: response of `GET /rooms/:roomId/replies`: the run that posted each agent's reply asked for, for the header of
 * the reply: how long it took (from when it was asked for, as Manage → Runs counts it) and how many steps, and whether
 * the reader may open it in Manage → Runs. Never why a run failed (ADR-0040) nor what a Tool answered. A seq that is not
 * an agent's reply is left out.
 */
export const ReplyRunsResponse = z.strictObject({
  replies: z.array(
    z.strictObject({
      seq: z.number().int().positive(),
      runId: RunId,
      durationMs: z.number().int().min(0).nullable(),
      steps: z.number().int().min(0),
      canSeeRun: z.boolean(),
      /**
       * #667: the run's tool calls, in order: a search of the Library, a wait for another run, or an operation of a
       * Tool the Room may name, and how each ended (`found`, `ok`, `needs_approval`…). Never what was asked nor what
       * came back.
       */
      toolCalls: z.array(
        z.strictObject({
          kind: z.enum(["search", "operation", "wait"]),
          toolName: z.string().nullable(),
          operation: z.string().nullable(),
          outcome: z.string(),
        }),
      ),
    }),
  ),
});
export type ReplyRunsResponse = z.infer<typeof ReplyRunsResponse>;

const RoomSummary = z.strictObject({
  id: RoomId,
  name: z.string(),
  createdAt: z.iso.datetime(),
});

/** Response of `POST /rooms`. */
export const RoomCreatedResponse = RoomSummary;
export type RoomCreatedResponse = z.infer<typeof RoomCreatedResponse>;

/**
 * Response of `GET /rooms`: the Rooms the person is a member of, the most recent activity first. `mentioned`: a
 * message after the last one they saw mentions them (#17), and the list shows "@" beside the Room; #388, so does the
 * reply, or the line of the failure, of a run they asked for. #304: a Room the person is suspended in comes with
 * `access: "suspended"` and only its id and name, for the "No access" mark (P5). #388: `pendingApprovals`, how many
 * requests of its agents wait for a member's decision there, for "Approval needed". #417: `agentWorking` says whether
 * at least one run is working; queued or awaiting approval does not count.
 */
/** #439: query of `GET /rooms`: `archived=true` lists the person's archived Rooms, its Archived list, in place of the rest. */
export const RoomListQuery = z.strictObject({ archived: z.enum(["true", "false"]).optional() });

export const RoomListResponse = z.strictObject({
  rooms: z.array(
    z.union([
      // The defaults read an answer of an API from before #17, #304 and #388, while the web and the API are deployed
      // apart.
      RoomSummary.extend({
        mentioned: z.boolean().default(false),
        agentWorking: z.boolean().default(false),
        pendingApprovals: z.number().int().nonnegative().default(0),
        access: z.literal("member").default("member"),
      }),
      z.strictObject({ id: RoomId, name: z.string(), access: z.literal("suspended") }),
    ]),
  ),
});
export type RoomListResponse = z.infer<typeof RoomListResponse>;

const RoomRole = z.enum(["admin", "member"]);

/**
 * Response of `GET /rooms/:roomId`, for an active member of the Room and for an Owner of the workspace, who reads it
 * without being a member (#21) and so is not in `members`. `agents`: the agents put in it (#17), with their current
 * name; an archived one stays, and cannot be mentioned until it is restored. #310: a member suspended in it (#304)
 * stays in `members` with `status: "suspended"`, for the "Suspended" of the Members panel (P5).
 */
export const RoomResponse = RoomSummary.extend({
  members: z.array(
    z.strictObject({
      userId: UserId,
      name: z.string(),
      photoVersion: PhotoVersion,
      role: RoomRole,
      // The default reads an answer of an API from before #310, while the web and the API are deployed apart.
      status: z.enum(["active", "suspended"]).default("active"),
    }),
  ),
  agents: z.array(z.strictObject({ agentId: AgentId, name: z.string(), archived: z.boolean() })).default([]),
  // #365: the Room's last seq, read with the person's membership; the web sends it back as `openedAtSeq` with what
  // they write in this opening. Absent from an API from before #365.
  lastSeq: z.number().int().min(0).optional(),
  // #420: what the person may change in the Room, as the `policy` module decides; the web shows the controls by them.
  // False in an answer of an API from before #420, while the web and the API are deployed apart.
  canRename: z.boolean().default(false),
  canManageMembers: z.boolean().default(false),
  canManageAgents: z.boolean().default(false),
  // #758 (ADR-0082): nobody links Collections to a Room anymore. Still read from an API from before it, while the web
  // and the API are deployed apart; nothing uses it.
  canManageCollections: z.boolean().optional(),
  // #439: the Room is archived, read-only; whether the person archives it and whether they restore it. False in an
  // answer of an API from before #439.
  archived: z.boolean().default(false),
  canArchive: z.boolean().default(false),
  canRestore: z.boolean().default(false),
  // #988 (ADR-0110): "Mark as decision" on a message, as the `policy` module decides; false before #988.
  canMarkMemory: z.boolean().default(false),
  // #1043: "Add agent to call", when a meeting bot is configured and the person may bring agents of the Room to a call.
  canStartCall: z.boolean().default(false),
  // #1244 (ADR-0143): "Bring agent to meeting", where the meeting gateway is configured and the person may bring agents
  // of the Room to an external meeting; false in an answer of an API from before #1244.
  canBringAgentToMeeting: z.boolean().default(false),
  // #1328: how the Room's agents take a turn uncalled, and whether the person switches it; "natural" and false in an
  // answer of an API from before #1328.
  turnTaking: TurnTaking.default("natural"),
  canChangeTurnTaking: z.boolean().default(false),
  // #1411 (ADR-0171): whether the team Room's lead welcomes new members, and whether the person switches it (an admin
  // of a team Room); true and false in an answer of an API from before #1411.
  welcomeNewMembers: z.boolean().default(true),
  canChangeWelcome: z.boolean().default(false),
});
export type RoomResponse = z.infer<typeof RoomResponse>;

/**
 * Every type of event the log of the Room holds. The list comes whole from #12, ahead of the writers; each type gets
 * its payload in the issue that first writes it.
 */
export const RoomEventType = z.enum([
  "message.posted",
  "reaction.changed",
  "member.added",
  "member.removed",
  "member.promoted",
  "member.demoted",
  "room.renamed",
  "agent.added",
  "agent.removed",
  "run.state_changed",
  // #20: added after #12's list, as the log's format only grows.
  "run.dismissed",
  // #248: a Collection linked to the Room or unlinked from it.
  "collection.added",
  "collection.removed",
  // #304: a member who lost access to a Collection the Room requires, and their return when they have it again.
  "member.suspended",
  "member.reinstated",
  // #386: an agent's run asked the Room to approve a write of a Tool, a person approved or declined it, or it expired;
  // and how the approved action ended.
  "approval.requested",
  "approval.approved",
  "approval.declined",
  "approval.expired",
  "action.finished",
  // #387: a person stopped the run that asked for the approval, which is no longer needed.
  "approval.cancelled",
  // #439: an admin or an Owner archived the Room, read-only from then on; an admin restored it.
  "room.archived",
  "room.restored",
  // #757 (ADR-0082): an agent suspended in the Room because a member does not read a Collection it now knows, and its
  // return once every member reads them all.
  "agent.suspended",
  "agent.reinstated",
  // #848: what Metis proposed to create in a personal conversation, and what its owner decided.
  "creation.proposed",
  "creation.completed",
  "creation.declined",
  // #988 (ADR-0110): an item of the Room's memory confirmed, replaced, forgotten or deleted permanently; ids only.
  "memory.confirmed",
  "memory.admitted",
  "memory.contested",
  "memory.conflicted",
  "memory.superseded",
  "memory.retracted",
  "memory.erased",
  // ADR-0122: a working run read messages sent to it while it worked (steers), at its next step.
  "run.messages_read",
  // #1043: a call of the Room, inside it or in an external meeting (#1293): started by a person with the agents it
  // brings, each line spoken in it (the speaker by name, a person of the workspace by id when the name is theirs), and
  // its end.
  "call.started",
  "call.utterance",
  "call.ended",
  // #1255: the transcription of an external meeting's call paused at someone's request, until the call ends.
  "call.transcription_paused",
  // #1278: a call ended with no line spoken in it: the system says there was nothing to summarize, in place of a summary.
  "call.nothing_to_summarize",
  "call.out_of_credits",
  "call.agents_idle",
  // #1405: an agent's run asked the Owners for a Tool it was not given, and an Owner's decision; ids only.
  "tool_request.created",
  "tool_request.accepted",
  "tool_request.declined",
]);

/** #905: expression only; never feedback to an agent or a command. */
export const ReactionEmoji = z.enum([
  "👍",
  "✅",
  "👀",
  "🙏",
  "💡",
  "⚠️",
  "⏳",
  "🚧",
  "❓",
  "👎",
  "🎉",
  "❤️",
  "👋",
  "😂",
  "😮",
  "😢",
]);
export type ReactionEmoji = z.infer<typeof ReactionEmoji>;
export const ChangeReactionBody = z.strictObject({
  eventId: EventId,
  messageSeq: z.number().int().positive(),
  emoji: ReactionEmoji.nullable(),
});
export const ReactionsQuery = repliesQuery();
export const AgentReactionEmoji = z.enum(["👍", "🙏", "🎉", "👋"]);
export const ReactionsResponse = z.strictObject({
  lastSeq: z.number().int().min(0),
  reactions: z.array(
    z.union([
      z.strictObject({ messageSeq: z.number().int().positive(), userId: UserId, emoji: ReactionEmoji }),
      z.strictObject({ messageSeq: z.number().int().positive(), agentId: AgentId, emoji: AgentReactionEmoji }),
    ]),
  ),
});
export type ReactionsResponse = z.infer<typeof ReactionsResponse>;
// ADR-0075: resolve the variant during validation so a malformed shape fails tests rather than module loading.
const ReactionChanged = z.lazy(() =>
  z
    .strictObject({
      seq: z.number().int().positive(),
      eventId: EventId,
      type: z.literal("reaction.changed"),
      author: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("user"), id: UserId }),
        z.strictObject({ type: z.literal("agent"), id: AgentId }),
      ]),
      payload: z.strictObject({ messageSeq: z.number().int().positive(), emoji: ReactionEmoji.nullable() }),
      createdAt: z.iso.datetime(),
    })
    .refine((event) => event.author.type === "user" || AgentReactionEmoji.safeParse(event.payload.emoji).success),
);

const MESSAGE_MAX_LENGTH = 20_000;

/** Who a message mentions (#17): an agent of the Room or a person of it, by id. The text is never read for it. */
const Mention = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("agent"), id: AgentId }),
  z.strictObject({ type: z.literal("user"), id: UserId }),
]);

/** Where a mention sits in the text, from `start` up to `end` (exclusive): the screen shows the name there. */
const MentionSpan = z.strictObject({
  start: z.number().int().min(0),
  end: z.number().int().positive(),
  type: z.enum(["agent", "user"]),
  id: z.string(),
});

const keyOf = (mention: { type: string; id: string }) => `${mention.type}:${mention.id}`;

/**
 * What makes the mentions of a message consistent: each once, in the order they first appear, each with at least
 * one place in the text, and the places inside the text, in order and apart.
 */
function mentionProblem(message: {
  text: string;
  mentions: Array<{ type: string; id: string }>;
  mentionSpans: Array<{ start: number; end: number; type: string; id: string }>;
}): string | null {
  const listed = message.mentions.map(keyOf);
  if (new Set(listed).size !== listed.length) return "Mention each one once.";
  let previousEnd = 0;
  const firstSeen: string[] = [];
  for (const span of message.mentionSpans) {
    if (span.start < previousEnd || span.end <= span.start || span.end > message.text.length) {
      return "Each mention needs its place in the text, in order and apart.";
    }
    previousEnd = span.end;
    const key = keyOf(span);
    if (!listed.includes(key)) return "Each place in the text must be of a listed mention.";
    if (!firstSeen.includes(key)) firstSeen.push(key);
  }
  if (firstSeen.join() !== listed.join()) return "List the mentions in the order they appear in the text.";
  return null;
}

/**
 * Body of `POST /rooms/:roomId/messages`. `eventId` is generated by the client and kept for every retry. The
 * positions of `mentionSpans` are in the text as trimmed.
 */
export const PostMessageBody = z
  .strictObject({
    eventId: EventId,
    text: z.string().trim().max(MESSAGE_MAX_LENGTH, { error: "Use at most 20,000 characters in a message." }),
    mentions: z.array(Mention).max(50).default([]),
    mentionSpans: z.array(MentionSpan).max(200).default([]),
    // #709: the attachments sent before, by `POST /rooms/:roomId/attachments`, to this Room.
    attachments: z.array(FileId).max(5, { error: "Attach at most 5 files to a message." }).optional(),
    // #365: the `lastSeq` of the reading of the Room in which the person wrote it. Suspended in the Room after it,
    // the message is refused (`suspended_since_opened`), even once they are back.
    openedAtSeq: z.number().int().min(0).optional(),
  })
  .superRefine((body, context) => {
    // #709, founder's decision: a message of files only has no text, as in the Dust.
    if (body.text === "" && !body.attachments?.length) {
      context.addIssue({ code: "custom", path: ["text"], message: "Write a message before sending it." });
    }
    const problem = mentionProblem(body);
    if (problem !== null) context.addIssue({ code: "custom", path: ["mentions"], message: problem });
  });
export type PostMessageBody = z.infer<typeof PostMessageBody>;

const Seq = z.coerce.number().int().min(0);

/** Query of `GET /rooms/:roomId/events`: the events after `after`, before `before`, or the most recent ones. */
export const RoomEventsQuery = z.strictObject({
  after: Seq.optional(),
  before: Seq.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** #250: what every citation of an agent's reply has: its number in the text, `:cite[n]`, and the chunk it cites. */
const citationOf = <T extends "notion" | "google_drive" | "file">(sourceKind: T) => ({
  number: z.number().int().positive(),
  sourceKind: z.literal(sourceKind),
  title: z.string(),
  /** The chunk the agent's search found, as the source said it then: what the citation shows on hover. */
  snippet: z.string(),
  documentId: z.string(),
  dataSourceId: DataSourceId,
});

/**
 * #250: a source an agent's reply cites (D15 of epic #2). A page of Notion or of Drive opens at its source; a file
 * sent opens through the API, by its id. The page's address may be missing when its source gave none.
 */
const Citation = z.discriminatedUnion("sourceKind", [
  StoredMemoryCitation.extend({
    workspaceId: WorkspaceId,
    roomId: RoomId,
    memoryId: MemoryId,
    versionId: MemoryId,
    confirmedBy: UserId.nullable(),
  }),
  z.strictObject({ ...citationOf("notion"), sourceUrl: z.url().nullable() }),
  z.strictObject({ ...citationOf("google_drive"), sourceUrl: z.url().nullable() }),
  z.strictObject({ ...citationOf("file"), fileId: FileId.nullable() }),
]);

/** #709: the file of `GET /rooms/:roomId/attachments/:fileId`. */
export const RoomAttachmentParam = z.strictObject({ roomId: RoomId, fileId: FileId });

/** #709: form of `POST /rooms/:roomId/attachments`: the file, in the part named `file`; its type and size are checked by the API. */
export const UploadAttachmentForm = z.object({ file: z.file() });

/** #709: a file sent with a message, as the Room shows it: its name, type and size. It opens by its id. */
export const AttachmentResponse = z.strictObject({
  id: FileId,
  name: z.string(),
  kind: AttachmentKind,
  sizeBytes: z.number().int().min(0),
});
export type AttachmentResponse = z.infer<typeof AttachmentResponse>;

/**
 * A message of a person, or the reply of an agent's run (#19). Only a message that mentions someone has mentions
 * (#17); one without, and every one before, has only the text. Only an agent's reply has `replyToSeq`: the seq of the
 * message that asked for it, which the reply shows above itself.
 */
const MessagePosted = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("message.posted"),
  author: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("user"), id: UserId }),
    z.strictObject({ type: z.literal("agent"), id: AgentId }),
  ]),
  payload: z.strictObject({
    text: z.string(),
    mentions: z.array(Mention).optional(),
    mentionSpans: z.array(MentionSpan).optional(),
    replyToSeq: z.number().int().positive().optional(),
    // #250: only an agent's reply that cites a source has them.
    citations: z.array(Citation).optional(),
    // #435: the version of the agent that wrote the reply, as it was then; replies written before #435 have none.
    agentVersion: z.number().int().positive().optional(),
    // #709: only a message sent with files has them.
    attachments: z.array(AttachmentResponse).optional(),
    // ADR-0123: only a request a Routine sent, in the name of whoever created it, has it.
    routine: RoutineMark.optional(),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * A change of the Room's members (#14). `userId` is the person the change is about and `name` their name when it
 * happened, so the line still reads after they leave the Room; the author is who made the change.
 */
const memberChange = <T extends "member.added" | "member.removed" | "member.promoted" | "member.demoted">(type: T) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("user"), id: UserId }),
    payload: z.strictObject({ userId: UserId, name: z.string() }),
    createdAt: z.iso.datetime(),
  });

/**
 * An agent put in the Room or taken out of it by an admin (#17), with the agent's name when it happened; the author
 * is the admin.
 */
const agentChange = <T extends "agent.added" | "agent.removed" | "agent.suspended" | "agent.reinstated">(type: T) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("user"), id: UserId }),
    payload: z.strictObject({ agentId: AgentId, name: z.string() }),
    createdAt: z.iso.datetime(),
  });
/**
 * A Collection linked to the Room or unlinked from it by an admin (#248), with the Collection's name when it happened;
 * the author is the admin. #301: the version of the Room's permissions the change made; the events written before
 * #301 have none. #754 (ADR-0082): `agentId` when an agent brought the Collection in, or took it out, as it entered or
 * left the Room; the admin's own links have none.
 */
const collectionChange = <T extends "collection.added" | "collection.removed">(type: T) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("user"), id: UserId }),
    payload: z.strictObject({
      collectionId: CollectionId,
      name: z.string(),
      permissionsVersion: z.number().int().positive().optional(),
      agentId: AgentId.optional(),
    }),
    createdAt: z.iso.datetime(),
  });

/**
 * #758 (ADR-0082): a removal is also the system's, of a link an admin made before the knowledge moved to the agents,
 * with `reason: "knowledge_moved_to_agents"`; the timeline shows no line of it (the founder's decision of 2026-10-31).
 */
const CollectionRemoved = collectionChange("collection.removed").extend({
  author: z.union([
    z.strictObject({ type: z.literal("user"), id: UserId }),
    z.strictObject({ type: z.literal("system") }),
  ]),
  payload: collectionChange("collection.removed").shape.payload.extend({
    reason: z.literal("knowledge_moved_to_agents").optional(),
  }),
});

/** A Collection by id and its name when the event happened. */
const NamedCollection = z.strictObject({ collectionId: CollectionId, name: z.string() });

/**
 * #304: a member suspended in the Room for lacking access to Collections it requires, or back once they read all of
 * them (#3, P1, P5, P10). `collections`: on a suspension, those the person lacks; on a return, those whose grant
 * brought them back; each with its name when it happened. The author is who changed the access, or the system for the
 * reconciliation, which nobody typed; on entering the default Room suspended (#303), the person
 * who accepted the invite.
 */
const memberAccessChange = <T extends "member.suspended" | "member.reinstated">(type: T) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: z.uuid(),
    type: z.literal(type),
    author: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("user"), id: UserId }),
      z.strictObject({ type: z.literal("system") }),
    ]),
    payload: z.strictObject({
      userId: UserId,
      name: z.string(),
      collections: z.array(z.strictObject({ collectionId: CollectionId, name: z.string() })),
    }),
    createdAt: z.iso.datetime(),
  });

/** An admin renamed the Room (#115): `name` is the Room's name from this event on. */
const RoomRenamed = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("room.renamed"),
  author: z.strictObject({ type: z.literal("user"), id: UserId }),
  payload: z.strictObject({ name: z.string() }),
  createdAt: z.iso.datetime(),
});

/**
 * #439: an admin of the Room, or an Owner of the workspace, archived it: read-only from this event on, and out of its
 * members' list. An admin restored it: open to writing again. The author is who did it. #440: the archive says how
 * many unfinished runs and pending approvals it cancelled; absent from an archive of #439.
 */
const roomArchiveChange = <T extends "room.archived" | "room.restored", P extends z.ZodType>(type: T, payload: P) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("user"), id: UserId }),
    payload,
    createdAt: z.iso.datetime(),
  });

const RoomArchived = roomArchiveChange(
  "room.archived",
  z.strictObject({
    cancelled: z.strictObject({ runs: z.number().int().min(0), approvals: z.number().int().min(0) }).optional(),
  }),
);
const RoomRestored = roomArchiveChange("room.restored", z.strictObject({}));

const runOf = { runId: RunId, agentId: AgentId, triggerSeq: z.number().int().positive() };

/**
 * #20: a run that reached one of its limits, which one, and who asked for it. It posted nothing. ADR-0040: the Room
 * says a sentence of its own for each limit.
 */
const LimitReachedRun = z.strictObject({
  ...runOf,
  status: z.literal("limit_reached"),
  // #1349 (ADR-0152): `plan_held`, refused at its admission because the workspace's plan is held. #1369 (ADR-0164):
  // `agent_cap`, refused at its admission because the agent reached a `hard` credit cap.
  reason: z.enum(["step_limit", "active_time_limit", "cost_limit", "credit_limit", "plan_held", "agent_cap"]),
  requestedBy: UserId,
});

/**
 * #20: a run that failed, and who asked for it. It posted nothing. ADR-0040: why is not said to the Room, except, #1157,
 * that Agora could not authenticate with the model's provider (`cause`), so the line does not blame the model.
 */
const FailedRun = z.strictObject({
  ...runOf,
  status: z.literal("failed"),
  requestedBy: UserId,
  cause: z.literal("provider_auth").optional(),
});

/**
 * #37: a run whose workflow was cancelled while it worked, what it left in the Room, and who asked for it: the text it
 * had written, posted with a notice (`partial_posted`), or nothing (`nothing_posted`), which the Room shows as a line
 * until it is dismissed.
 */
const CancelledRun = z.strictObject({
  ...runOf,
  status: z.literal("cancelled"),
  reason: z.enum(["partial_posted", "nothing_posted"]),
  requestedBy: UserId,
});

/**
 * #387 (P10 of epic #4): a run an active member of the Room stopped while it worked, waited for another run or for an
 * approval. Nothing of its reply was posted, nor its partial text (unlike #37). `stoppedBy` is who stopped it;
 * `actions`, the approved actions it had executed by then, as their requests named them, each one done before the stop
 * took effect: an empty list when it had done nothing in other tools.
 */
const StoppedRun = z.strictObject({
  ...runOf,
  status: z.literal("cancelled"),
  reason: z.literal("stopped"),
  requestedBy: UserId,
  stoppedBy: UserId,
  actions: z.array(z.strictObject({ approvalId: ApprovalId, toolName: z.string(), operation: z.string() })),
});

/** #387: a run an active member of the Room removed from its queue before it started: it never worked. */
const RemovedRun = z.strictObject({
  ...runOf,
  status: z.literal("cancelled"),
  reason: z.literal("removed_from_queue"),
  requestedBy: UserId,
  stoppedBy: UserId,
});

/**
 * A run of an agent changed state (#18): `queued` when a person's mention asked for it, `working` while the model
 * generates, `done` when the reply is ready. `triggerSeq` is the seq of the message that asked for it. Nobody typed
 * it, so its author is the system. #20: a run that posted nothing because it reached one of its limits
 * (`limit_reached`) or failed (`failed`) says who asked for it: the Room shows a line of it until that person or an
 * admin of the Room dismisses it or tries it again (#233).
 */
const RunStateChanged = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("run.state_changed"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.discriminatedUnion("status", [
    // #233: a run launched again by "Try again" on the line of a run that failed or stopped says which one it repeats.
    z.strictObject({ ...runOf, status: z.literal("queued"), retryOf: RunId.optional() }),
    // #386: `awaiting_approval`, the run paused on a write until it is decided; `working` again once it goes on.
    z.strictObject({ ...runOf, status: z.enum(["working", "done", "awaiting_approval"]) }),
    LimitReachedRun,
    FailedRun,
    // #387: a cancelled run says what it left (#37), or that a person stopped it or removed it from the queue.
    z.discriminatedUnion("reason", [CancelledRun, StoppedRun, RemovedRun]),
  ]),
  createdAt: z.iso.datetime(),
});

/**
 * ADR-0122: a working run read, at its next step, the messages that called its agent while it worked (steers): each
 * one by its `seq`, so the Room shows "Read by Atlas" under it. Ids only; the text is the messages' own.
 */
const RunMessagesRead = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("run.messages_read"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({
    runId: RunId,
    agentId: AgentId,
    messageSeqs: z.array(z.number().int().positive()).min(1),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * A person dismissed, for everyone in the Room, the line of a run that stopped at a limit or failed (#20): who asked
 * for it or an admin of the Room. The author is who dismissed it.
 */
const RunDismissed = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("run.dismissed"),
  author: z.strictObject({ type: z.literal("user"), id: UserId }),
  payload: z.strictObject({ runId: RunId, agentId: AgentId }),
  createdAt: z.iso.datetime(),
});

/**
 * #386 (P3 of epic #4): an agent's run asks the Room to approve a write of a Tool, and every active member sees it
 * whole: who asked for the run, the Tool by its name then, the operation and each argument exactly as it will run, and
 * until when it may be decided. The author is the agent: the request entered through the gate, as its replies do.
 */
const ApprovalRequested = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("approval.requested"),
  author: z.strictObject({ type: z.literal("agent"), id: AgentId }),
  payload: z.strictObject({
    approvalId: ApprovalId,
    runId: RunId,
    requestedBy: UserId,
    toolId: ToolId,
    toolName: z.string(),
    toolAccountName: z.string().optional(),
    operation: z.string(),
    args: z.record(z.string(), z.unknown()),
    expiresAt: z.iso.datetime(),
    /**
     * #693 (D2, ADR-0078): the write is made with this person's own account, on a personal Tool: only they decide it.
     * Absent for a shared Tool, and in the requests written before #693.
     */
    accountOwner: UserId.optional(),
    /**
     * #626 (ADR-0078): the run waits for `accountOwner` to connect their own account, not for a decision: their
     * connecting approves it, and they may decline it. Absent for a write's decision.
     */
    needsAccount: z.literal(true).optional(),
    /** Launch pack: the catalog's id of the Tool's server (`linear`, `github`), for its mark; absent for another server. */
    toolServer: z.string().optional(),
    /**
     * Launch pack (ADR-0119): a standing "Always allow" approved it as it was requested, without asking now; `createdBy`
     * is who made the rule. The request is not pending: it is approved from the start.
     */
    rule: z.strictObject({ ruleId: ApprovalRuleId, createdBy: UserId }).optional(),
    /**
     * ADR-0168: the agent's "Read and write" level on the Tool ran it without asking; `grantedBy` is the Owner who set
     * that level. Approved from the start, as by a rule.
     */
    byLevel: z.strictObject({ grantedBy: UserId }).optional(),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * #386: an active member of the Room approved or declined the request; the author is who decided. Launch pack
 * (ADR-0119): an approval may also make a standing rule (`ruleId`, with where it applies: this Room or every Room);
 * a decline may say why (`reason`), which the agent reads.
 */
const decisionOf = <T extends "approval.approved" | "approval.declined", P extends z.ZodRawShape>(type: T, extra: P) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("user"), id: UserId }),
    payload: z.strictObject({ approvalId: ApprovalId, runId: RunId, ...extra }),
    createdAt: z.iso.datetime(),
  });
const ApprovalApproved = decisionOf("approval.approved", {
  rule: z.strictObject({ ruleId: ApprovalRuleId, scope: z.enum(["room", "everywhere"]) }).optional(),
});
const ApprovalDeclined = decisionOf("approval.declined", { reason: z.string().optional() });

/** #386: nobody decided the request in its time, which counts as declined; nobody typed it. */
const ApprovalExpired = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("approval.expired"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ approvalId: ApprovalId, runId: RunId }),
  createdAt: z.iso.datetime(),
});

/**
 * #387 (P10): a person stopped the run while its request waited for a decision: the request is no longer needed, and
 * nobody may decide it. `stoppedBy` is who stopped the run; nobody typed this event.
 */
const ApprovalCancelled = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("approval.cancelled"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ approvalId: ApprovalId, runId: RunId, stoppedBy: UserId }),
  createdAt: z.iso.datetime(),
});

/**
 * #386: how the approved action ended, its state only, never what the Tool answered: done (`executed`), refused by the
 * Tool (`failed`), stopped with its worker, never tried again (`interrupted`), or not called, as the Room no longer
 * allowed it (`not_allowed`). #493: an interrupted one says whether the Tool was called first (`toolCalled`), when that
 * is known: then the action may have happened in the service, and the Room checks there. Absent before #493.
 */
const ActionFinished = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("action.finished"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({
    approvalId: ApprovalId,
    runId: RunId,
    status: z.enum(["executed", "failed", "interrupted", "not_allowed"]),
    toolCalled: z.boolean().optional(),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * #848: Metis proposes a configuration in the owner's personal conversation; nothing exists in the Library yet. The
 * configuration lives only here, in the conversation only they read.
 */
const CreationProposed = z.lazy(() =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal("creation.proposed"),
    author: z.strictObject({ type: z.literal("agent"), id: AgentId }),
    payload: z.strictObject({ proposalId: ProposalId, proposal: ProposedItem }),
    createdAt: z.iso.datetime(),
  }),
);

/** #848: the proposal became an item of the Library, once. The system writes it; `decidedBy` is who validated it. */
const CreationCompleted = z.lazy(() =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal("creation.completed"),
    author: z.strictObject({ type: z.literal("system") }),
    payload: z.strictObject({ proposalId: ProposalId, decidedBy: UserId, item: CreatedItem }),
    createdAt: z.iso.datetime(),
  }),
);

/** #848: the owner declined the proposal; nothing was created. */
const CreationDeclined = z.lazy(() =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal("creation.declined"),
    author: z.strictObject({ type: z.literal("system") }),
    payload: z.strictObject({ proposalId: ProposalId, decidedBy: UserId }),
    createdAt: z.iso.datetime(),
  }),
);

/**
 * #1405: an agent's run asked the Owners for a Tool of the workspace it was not given (`created`), and an Owner gave it
 * (`accepted`) or declined (`declined`). The system writes them, with nothing in them: the Room's log is read by every
 * member, and the request, its agent, its Tool and who decided are only for who may see them. The card reads them
 * through `GET /tool-requests/room/:roomId`, which says the `seq` of each request's `created` and checks the reader at
 * each read; a decision only tells the card to read again.
 */
const toolRequestEvent = <T extends "tool_request.created" | "tool_request.accepted" | "tool_request.declined">(
  type: T,
) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.strictObject({ type: z.literal("system") }),
    payload: z.strictObject({}),
    createdAt: z.iso.datetime(),
  });

/**
 * #988 (ADR-0110): the events of the Room's memory carry ids, the kind, who acted and the seqs it came from; never the
 * statement nor the rationale, which live in the item and can be deleted permanently.
 */
const memoryEvent = <
  T extends "memory.superseded" | "memory.retracted" | "memory.erased" | "memory.contested" | "memory.conflicted",
>(
  type: T,
) =>
  z.strictObject({
    seq: z.number().int().positive(),
    eventId: EventId,
    type: z.literal(type),
    author: z.union([
      z.strictObject({ type: z.literal("user"), id: UserId }),
      z.strictObject({ type: z.literal("system") }),
    ]),
    payload: z.strictObject({ memoryId: MemoryId, kind: MemoryKind }),
    createdAt: z.iso.datetime(),
  });

const MemoryConfirmed = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("memory.confirmed"),
  author: z.strictObject({ type: z.literal("user"), id: UserId }),
  payload: z.strictObject({
    memoryId: MemoryId,
    kind: MemoryKind,
    sourceSeqs: z.array(z.number().int().positive()),
    supersedesId: MemoryId.optional(),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * #1043: a person started a call of the Room with agents: a call inside the Room itself, `livekit` (#1214, ADR-0138),
 * or one in an external meeting of Google Meet, Zoom or Teams (#1230, ADR-0143), whose link stays out of the log.
 */
const CallStarted = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.started"),
  author: z.strictObject({ type: z.literal("user"), id: UserId }),
  payload: z.strictObject({ callId: CallId, agentIds: z.array(AgentId), platform: CallPlatform }),
  createdAt: z.iso.datetime(),
});

/**
 * #1043: one line spoken in the call, written by the system: who spoke is in the payload, by the name the call shows.
 * #1255: an external speaker (someone in an external meeting, not a person of Ágora) has no `userId`: only the name the
 * meeting showed, or "Participant" when the bridge could not tell who spoke.
 */
const CallUtterance = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.utterance"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({
    callId: CallId,
    speaker: z.strictObject({ name: z.string(), userId: UserId.optional() }),
    text: z.string(),
    durationMs: z.number().int().min(0),
  }),
  createdAt: z.iso.datetime(),
});

/**
 * #1043: the call ended, by a person or because every bot left. #1243 (ADR-0144): an external meeting's call that the
 * meeting gateway could not stay in says why: the host or the platform refused it (`meeting_denied`), it could not go
 * on (`meeting_failed`), or it left the meeting (`meeting_left`: the meeting ended, only bots stayed, someone asked
 * it to leave, or it reached the longest a meeting is attended). Absent on every other end.
 */
export const CallEndReason = z.enum(["meeting_denied", "meeting_failed", "meeting_left"]);
export type CallEndReason = z.infer<typeof CallEndReason>;

const CallEnded = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.ended"),
  author: z.union([
    z.strictObject({ type: z.literal("user"), id: UserId }),
    z.strictObject({ type: z.literal("system") }),
  ]),
  payload: z.strictObject({ callId: CallId, reason: CallEndReason.optional() }),
  createdAt: z.iso.datetime(),
});

/**
 * #1255: someone in the external meeting said "stop transcribing": no line of the call is written from then on, until
 * it ends, and the Room shows that the transcription was paused at someone's request.
 */
const CallTranscriptionPaused = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.transcription_paused"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ callId: CallId }),
  createdAt: z.iso.datetime(),
});

/**
 * #1278: the call ended with no line spoken in it, so it has no summary: the system writes this line in the Room
 * instead of asking the call's agent for one. Once per call.
 */
const CallNothingToSummarize = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.nothing_to_summarize"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ callId: CallId }),
  createdAt: z.iso.datetime(),
});

/**
 * #1339: the call's workspace ran out of credits with billing enforced: the system says so in the Room, and the agents
 * leave the call 5 minutes later. The people go on talking. Once per call.
 */
const CallOutOfCredits = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.out_of_credits"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ callId: CallId }),
  createdAt: z.iso.datetime(),
});

/**
 * #1370 (ADR-0165): no one spoke in the call inside the Room for `idleMinutes`, with billing enforced: the system says so
 * in the Room, and the agents leave the call, which goes on for the people. Once per call.
 */
const CallAgentsIdle = z.strictObject({
  seq: z.number().int().positive(),
  eventId: EventId,
  type: z.literal("call.agents_idle"),
  author: z.strictObject({ type: z.literal("system") }),
  payload: z.strictObject({ callId: CallId, idleMinutes: z.number().int().positive() }),
  createdAt: z.iso.datetime(),
});

/** One event of the log of the Room. Its schema only grows: old events are never rewritten. */
export const RoomEvent = z.discriminatedUnion("type", [
  MessagePosted,
  ReactionChanged,
  memberChange("member.added"),
  memberChange("member.removed"),
  memberChange("member.promoted"),
  memberChange("member.demoted"),
  agentChange("agent.added"),
  agentChange("agent.removed"),
  collectionChange("collection.added"),
  CollectionRemoved,
  memberAccessChange("member.suspended"),
  memberAccessChange("member.reinstated"),
  // #757 (ADR-0082): an agent suspended in the Room after its knowledge changed, because these active members do not
  // read these Collections it would bring, each with its name when it happened; and its return. The author is who
  // changed the agent or the access.
  agentChange("agent.suspended").extend({
    payload: z.strictObject({
      agentId: AgentId,
      name: z.string(),
      collections: z.array(z.strictObject({ collectionId: CollectionId, name: z.string() })),
      userIds: z.array(UserId),
      // As the person reading reads them: `collections` names only those they read; this counts the others.
      hiddenCollectionCount: z.number().int().min(0),
    }),
  }),
  agentChange("agent.reinstated"),
  RoomRenamed,
  RoomArchived,
  RoomRestored,
  RunStateChanged,
  RunDismissed,
  RunMessagesRead,
  ApprovalRequested,
  ApprovalApproved,
  ApprovalDeclined,
  ApprovalExpired,
  ActionFinished,
  ApprovalCancelled,
  CreationProposed,
  CreationCompleted,
  CreationDeclined,
  MemoryConfirmed,
  MemoryConfirmed.extend({ type: z.literal("memory.admitted"), author: z.strictObject({ type: z.literal("system") }) }),
  memoryEvent("memory.contested"),
  memoryEvent("memory.conflicted"),
  memoryEvent("memory.superseded"),
  memoryEvent("memory.retracted"),
  memoryEvent("memory.erased"),
  CallStarted,
  CallUtterance,
  CallEnded,
  CallTranscriptionPaused,
  CallNothingToSummarize,
  CallOutOfCredits,
  CallAgentsIdle,
  toolRequestEvent("tool_request.created"),
  toolRequestEvent("tool_request.accepted"),
  toolRequestEvent("tool_request.declined"),
]);
export type RoomEvent = z.infer<typeof RoomEvent>;

/** Response of `GET /rooms/:roomId/events`: a page in ascending `seq`, and the Room's last `seq`. */
export const RoomEventsResponse = z.strictObject({
  events: z.array(RoomEvent),
  lastSeq: z.number().int().min(0),
});
export type RoomEventsResponse = z.infer<typeof RoomEventsResponse>;

/** Body of `POST /rooms/:roomId/members`: an admin adds a person of the workspace. `eventId` as in a message. */
export const AddRoomMemberBody = z.strictObject({ eventId: EventId, userId: UserId });
export type AddRoomMemberBody = z.infer<typeof AddRoomMemberBody>;

export const RoomMemberParam = z.strictObject({ roomId: RoomId, userId: UserId });

/** Body of `PATCH /rooms/:roomId/members/:userId`: "Make admin" (`admin`) or "Remove admin role" (`member`). */
export const ChangeRoomMemberRoleBody = z.strictObject({ eventId: EventId, role: RoomRole });
export type ChangeRoomMemberRoleBody = z.infer<typeof ChangeRoomMemberRoleBody>;

/** Body of `DELETE /rooms/:roomId/members/:userId`: "Remove from Room", or "Leave Room" for oneself. */
export const RemoveRoomMemberBody = z.strictObject({ eventId: EventId });
export type RemoveRoomMemberBody = z.infer<typeof RemoveRoomMemberBody>;

/**
 * Response of `GET /rooms/:roomId/candidates`: the people of the workspace not in the Room, for an admin. #303:
 * `missingCollections`, the Collections of the Room's entry requirement each one lacks; with any, they cannot join.
 */
export const RoomCandidatesResponse = z.strictObject({
  people: z.array(
    z.strictObject({
      userId: UserId,
      name: z.string(),
      email: z.string(),
      missingCollections: z.array(NamedCollection),
    }),
  ),
});
export type RoomCandidatesResponse = z.infer<typeof RoomCandidatesResponse>;

/**
 * Body of `POST /rooms/:roomId/access-requests` (#303): an admin of the Room asks the Owners for a person's access to
 * the Collections the Room requires. #959: with `agentId`, for a member of the Room, the Collections of that agent
 * they do not read, which keep it out of the Room. A resend of the same `eventId` emails nobody again.
 */
export const RequestAccessBody = z.strictObject({ eventId: EventId, userId: UserId, agentId: AgentId.optional() });
export type RequestAccessBody = z.infer<typeof RequestAccessBody>;

/** Response of `POST /rooms/:roomId/access-requests`: the Collections asked for. */
export const AccessRequestResponse = z.strictObject({ collections: z.array(NamedCollection).min(1) });
export type AccessRequestResponse = z.infer<typeof AccessRequestResponse>;

/** Body of `POST /rooms/:roomId/agents`: an admin puts an agent of the workspace's catalog in the Room (#17). */
export const AddRoomAgentBody = z.strictObject({ eventId: EventId, agentId: AgentId });
export type AddRoomAgentBody = z.infer<typeof AddRoomAgentBody>;

export const RoomAgentParam = z.strictObject({ roomId: RoomId, agentId: AgentId });

/** Body of `DELETE /rooms/:roomId/agents/:agentId`: an admin takes the agent out of the Room. */
export const RemoveRoomAgentBody = z.strictObject({ eventId: EventId });
export type RemoveRoomAgentBody = z.infer<typeof RemoveRoomAgentBody>;

/** Body of `POST /rooms/:roomId/read`: the last seq the person saw in the Room (#17). The stored one only grows. */
export const MarkRoomReadBody = z.strictObject({ seq: z.number().int().min(0) });
export type MarkRoomReadBody = z.infer<typeof MarkRoomReadBody>;
/** Body of `POST /rooms/:roomId/join` (#21): an Owner who reads the Room adds themself. `eventId` as in a message. */
export const JoinRoomBody = z.strictObject({ eventId: EventId });
export type JoinRoomBody = z.infer<typeof JoinRoomBody>;

/**
 * Response of `GET /rooms/all`, only for Owners (#21): every Room of the workspace, the most recent first, with its
 * admins, how many members it has and whether the Owner asking is one of them.
 */
export const AllRoomsResponse = z.strictObject({
  rooms: z.array(
    RoomSummary.extend({
      admins: z.array(z.strictObject({ userId: UserId, name: z.string() })),
      memberCount: z.number().int().min(0),
      isMember: z.boolean(),
      // #439: false in an answer of an API from before #439.
      archived: z.boolean().default(false),
      // #711: the workspace's default Room, which is never archived; false in an answer of an API from before #711.
      isDefault: z.boolean().default(false),
    }),
  ),
});
export type AllRoomsResponse = z.infer<typeof AllRoomsResponse>;

/** Query of `GET /rooms/search` (#651): what the person typed in the search of Work. */
export const WorkSearchQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(2, { error: "Type at least 2 characters." })
    .max(100, { error: "Use at most 100 characters." }),
});
export type WorkSearchQuery = z.infer<typeof WorkSearchQuery>;

/**
 * Response of `GET /rooms/search` (#651): the person's Rooms whose name matches, and the messages that match in the
 * Rooms they read, the most recent first, each with the part of its text around the match. Only their workspace.
 */
export const WorkSearchResponse = z.strictObject({
  // #711: whether the Room is archived, for its badge; false in an answer of an API from before #711.
  rooms: z.array(z.strictObject({ id: RoomId, name: z.string(), archived: z.boolean().default(false) })),
  messages: z.array(
    z.strictObject({
      roomId: RoomId,
      roomName: z.string(),
      roomArchived: z.boolean().default(false),
      seq: z.number().int().positive(),
      author: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("user"), id: UserId, name: z.string() }),
        z.strictObject({ type: z.literal("agent"), id: AgentId, name: z.string() }),
      ]),
      createdAt: z.iso.datetime(),
      snippet: z.string(),
    }),
  ),
});
export type WorkSearchResponse = z.infer<typeof WorkSearchResponse>;

/** Query of `GET /rooms/access-log`: only the openings of one Room, of one Owner, or both. */
export const AccessLogQuery = z.strictObject({ roomId: RoomId.optional(), userId: UserId.optional() });
export type AccessLogQuery = z.infer<typeof AccessLogQuery>;

/**
 * Response of `GET /rooms/access-log`, only for Owners (#21): the "Access log" tab, each opening of a Room by an Owner
 * who was not a member of it, the most recent first. Who, which Room and when; never what the Room holds. `owners` is
 * every Owner with an entry in the workspace's log, whatever the filter and however old: the choices of the filter.
 */
export const AccessLogResponse = z.strictObject({
  entries: z.array(
    z.strictObject({
      userId: UserId,
      ownerName: z.string(),
      roomId: RoomId,
      roomName: z.string(),
      openedAt: z.iso.datetime(),
    }),
  ),
  owners: z.array(z.strictObject({ userId: UserId, name: z.string() })),
});
export type AccessLogResponse = z.infer<typeof AccessLogResponse>;

/** The ids of a run of a Room in a route (#20). */
export const RoomRunParam = z.strictObject({ roomId: RoomId, runId: RunId });

/**
 * Body of `POST /rooms/:roomId/runs/:runId/dismiss` (#20): who asked for a run that stopped or failed, or an admin of
 * the Room, dismisses its line for everyone in the Room. `eventId` as in a message.
 */
export const DismissRunBody = z.strictObject({ eventId: EventId });

/**
 * Response of `POST /rooms/:roomId/runs/:runId/retry` (#233): the run "Try again" launched for the same message, the
 * same one for every click (201 for the click that launched it, 200 for the others).
 */
export const RetryRunResponse = z.strictObject({ runId: RunId });
export type RetryRunResponse = z.infer<typeof RetryRunResponse>;

/**
 * Body of `POST /rooms/:roomId/runs/:runId/stop` (#387): an active member of the Room stops a run, or removes it from
 * the queue when it has not started. `eventId` as in a message: a resend of it stops nothing again.
 */
export const StopRunBody = z.strictObject({ eventId: EventId });

/**
 * Response of `POST /rooms/:roomId/runs/:runId/stop` (#387): `removed_from_queue`, the run never started and never
 * will (200); `stopped`, the run was told to stop, and ends without posting anything as soon as an action it is
 * executing ends (202).
 */
export const StopRunResponse = z.strictObject({ outcome: z.enum(["stopped", "removed_from_queue"]) });
export type StopRunResponse = z.infer<typeof StopRunResponse>;

/** #386: the ids of an approval of a Room in a route. */
export const ApprovalParam = z.strictObject({ roomId: RoomId, approvalId: ApprovalId });

/**
 * Body of `POST /rooms/:roomId/approvals/:approvalId/decision` (#386): an active member of the Room approves or declines
 * an agent's request. `eventId` as in a message: a resend of it decides nothing again.
 */
export const DecideApprovalBody = z.discriminatedUnion("decision", [
  z.strictObject({
    eventId: EventId,
    decision: z.literal("approve"),
    /** Launch pack (ADR-0119): "Always allow" this operation for the agent, in this Room or in every Room. */
    alwaysAllow: z.enum(["room", "everywhere"]).optional(),
  }),
  z.strictObject({
    eventId: EventId,
    decision: z.literal("decline"),
    /** Launch pack: why, for the agent to adapt; optional. */
    reason: z.string().trim().max(500).optional(),
  }),
]);
export type DecideApprovalBody = z.infer<typeof DecideApprovalBody>;

/**
 * #632: what the reader may do with a line, as the API decides it: dismiss it, and launch the run again. #648: on a
 * line of a run that did not respond, open the run in Runs, where why it failed is (ADR-0040), and edit its agent.
 */
const lineActions = {
  canDismiss: z.boolean(),
  canRetry: z.boolean(),
  canSeeRun: z.boolean(),
  canEditAgent: z.boolean(),
};

/**
 * Response of `GET /rooms/:roomId/runs/attention` (#20): the runs of the Room that stopped or failed and whose line
 * nobody dismissed, in the order they were asked for. The web shows a line for each until it is dismissed. #1158: and
 * the runs a person stopped that no run repeats yet, whose stop line offers Try again.
 */
export const RunsNeedingAttentionResponse = z.strictObject({
  runs: z.array(
    z.discriminatedUnion("status", [
      LimitReachedRun.extend(lineActions),
      FailedRun.extend(lineActions),
      // #37: only a cancelled run that posted nothing has a line. #1158: a run a person stopped or removed from the
      // queue is listed for Try again only; its line is the stop's own, and it is never dismissed.
      CancelledRun.extend({ reason: z.enum(["nothing_posted", "stopped", "removed_from_queue"]), ...lineActions }),
    ]),
  ),
});
export type RunsNeedingAttentionResponse = z.infer<typeof RunsNeedingAttentionResponse>;

/** #709 (d): how a draft is rewritten: its mistakes fixed, made shorter, or made more formal. */
export const DraftRewriteStyle = z.enum(["fix", "shorten", "formal"]);
export type DraftRewriteStyle = z.infer<typeof DraftRewriteStyle>;

/** #709 (d): body of `POST /rooms/:roomId/draft-rewrites`: the draft being written, and how to rewrite it. */
export const RewriteDraftBody = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1, { error: "Write something to rewrite." })
    .max(MESSAGE_MAX_LENGTH, { error: "Use at most 20,000 characters in a message." }),
  style: DraftRewriteStyle,
});

/** #709 (d): the rewrite, for the person to take or leave; nothing is sent. */
export const RewriteDraftResponse = z.strictObject({ text: z.string() });
export type RewriteDraftResponse = z.infer<typeof RewriteDraftResponse>;

/**
 * #709 (d), ADR-0084: a draft as the API leaves it in Valkey for the Run Worker, under the id the workflow carries:
 * never in Temporal's history.
 */
export const StoredDraftRewrite = z.strictObject({ text: z.string(), style: DraftRewriteStyle, model: z.string() });
