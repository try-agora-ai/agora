import type { CallPlatform, RoomEvent } from "@agora/contracts";
import {
  Archive,
  ArchiveRestore,
  BookmarkCheck,
  BookmarkMinus,
  BookmarkPlus,
  BookmarkX,
  Bot,
  BotOff,
  LayersMinus,
  LayersPlus,
  ListX,
  LogOut,
  type LucideIcon,
  MicOff,
  OctagonPause,
  Pencil,
  Phone,
  PhoneOff,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
} from "lucide-react";
import { callNameOf } from "@/lib/meeting-platform.ts";

/** #440: what an archive cancelled, after its line: "· 1 run and 1 approval canceled"; nothing when it cancelled none. */
function cancelledText(cancelled: { runs: number; approvals: number } | undefined): string {
  if (!cancelled) return "";
  const parts = [
    cancelled.runs > 0 ? `${cancelled.runs} ${cancelled.runs === 1 ? "run" : "runs"}` : null,
    cancelled.approvals > 0 ? `${cancelled.approvals} ${cancelled.approvals === 1 ? "approval" : "approvals"}` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "" : ` · ${parts.join(" and ")} canceled`;
}

/** #988: an item of Room memory, by its kind, in a line of the conversation. */
const KIND_TEXT = {
  decision: "a decision",
  commitment: "a commitment",
  fact: "a fact",
  open_question: "an open question",
} as const;

// ADR-0122: a run's receipt is not a line of its own; it shows under the messages it read.
type SystemEvent = Exclude<
  RoomEvent,
  { type: "message.posted" | "reaction.changed" | "run.dismissed" | "run.messages_read" | ApprovalLine }
>;

/**
 * #386: the request for an approval, its decision and its action; their cards are #391's, and no line shows them yet.
 * #387: nor the request a stop cancelled, whose line is #392's.
 */
type ApprovalLine =
  | "approval.requested"
  | "approval.approved"
  | "approval.declined"
  | "approval.expired"
  | "action.finished"
  | "approval.cancelled"
  // #1405: a request for a Tool reads as its card, which shows its decision too.
  | "tool_request.created"
  | "tool_request.accepted"
  | "tool_request.declined";

/**
 * What a change of members (#14), of agents (#17), of Collections (#248) or of the Room's name (#115) reads as in the
 * conversation, and the icon of its kind (pen.dev Event=…; the rename has no design of its own and follows the others).
 * The Collections' lines are design/242-room-collections: `layers-minus` where the pen.dev's Lucide only had
 * `circle-minus`.
 */
function lineOf(
  event: SystemEvent,
  authorName: string,
  agentName: string,
  nameOfAgent: (agentId: string) => string,
  callPlatform: CallPlatform | null,
): { icon: LucideIcon; text: string; done?: string[] } | null {
  if (event.type === "run.state_changed") {
    const run = event.payload;
    if (run.status === "cancelled" && run.reason === "removed_from_queue")
      return { icon: ListX, text: `${authorName} removed the request to ${agentName} from the queue.` };
    if (run.status === "cancelled" && run.reason === "stopped")
      return {
        icon: OctagonPause,
        text: `${authorName} stopped ${agentName}.`,
        done: run.actions.length
          ? run.actions.map(
              (action) =>
                `${action.operation === "create_issue" ? "Created an issue" : action.operation} in ${action.toolName}`,
            )
          : ["Nothing had been done in other Tools."],
      };
    return null;
  }
  // #439: who archived or restored the Room; the banner and Restore of the archived Room are #441's.
  if (event.type === "room.archived") {
    return { icon: Archive, text: `${authorName} archived the Room${cancelledText(event.payload.cancelled)}` };
  }
  if (event.type === "room.restored") return { icon: ArchiveRestore, text: `${authorName} restored the Room` };
  if (event.type === "room.renamed") {
    return { icon: Pencil, text: `${authorName} renamed the Room to ${event.payload.name}` };
  }
  // #756 (ADR-0082): a Collection an agent brought in, or took out, reads as the agent's, under its own line.
  if (event.type === "collection.added") {
    const { agentId } = event.payload;
    if (agentId) return { icon: LayersPlus, text: `${nameOfAgent(agentId)} brought ${event.payload.name}` };
    return { icon: LayersPlus, text: `${authorName} added the Collection ${event.payload.name}` };
  }
  if (event.type === "collection.removed") {
    // #758: the retirement of an admin's old link, when the knowledge moved to the agents, shows no line (the founder's
    // decision of 2026-10-31: no notice). Its event stays in the log and still moves the Room's permissions.
    if (event.payload.reason === "knowledge_moved_to_agents") return null;
    const { agentId } = event.payload;
    if (agentId) return { icon: LayersMinus, text: `${nameOfAgent(agentId)} took ${event.payload.name} out` };
    return { icon: LayersMinus, text: `${authorName} removed the Collection ${event.payload.name}` };
  }
  switch (event.type) {
    // #932: proposal cards arrive separately; these events have no system line.
    case "creation.proposed":
    case "creation.completed":
    case "creation.declined":
      return null;
    // #988 (ADR-0110): the event has no text, only the kind; the item is in Room memory. A replacement reads once, on
    // its confirmation: the line of the replaced item would repeat it.
    case "memory.confirmed":
      return event.payload.supersedesId
        ? { icon: BookmarkCheck, text: `${authorName} replaced ${KIND_TEXT[event.payload.kind]} in Room memory` }
        : { icon: BookmarkPlus, text: `${authorName} marked ${KIND_TEXT[event.payload.kind]} for Room memory` };
    case "memory.admitted":
      return null;
    case "memory.contested":
      return { icon: BookmarkMinus, text: `${authorName} contested ${KIND_TEXT[event.payload.kind]} in Room memory` };
    case "memory.conflicted":
      if (event.author.type === "system") return null;
      return { icon: BookmarkMinus, text: "Room memory has an unresolved conflict" };
    case "memory.superseded":
      return null;
    case "memory.retracted":
      return { icon: BookmarkMinus, text: `${authorName} forgot ${KIND_TEXT[event.payload.kind]} in Room memory` };
    case "memory.erased":
      return {
        icon: BookmarkX,
        text: `${authorName} deleted ${KIND_TEXT[event.payload.kind]} from Room memory permanently`,
      };
    // #1043: the start and end of a call, named by where it happens (#1293); its lines have a card of their own.
    case "call.started": {
      const count = event.payload.agentIds.length;
      const who = count === 1 ? nameOfAgent(event.payload.agentIds[0] ?? "") : `${count} agents`;
      return { icon: Phone, text: `${authorName} brought ${who} to a ${callNameOf(event.payload.platform)}` };
    }
    case "call.ended": {
      // #1293: the end carries no platform; it is named after its call when the Room knows where that call happened.
      const call = callPlatform === null ? "call" : callNameOf(callPlatform);
      return {
        icon: PhoneOff,
        text: event.author.type === "system" ? `The ${call} ended` : `${authorName} ended the ${call}`,
      };
    }
    case "call.utterance":
      return null;
    // #1255: someone in the external meeting asked to stop the transcription; nothing of the call is written after.
    case "call.transcription_paused":
      return { icon: MicOff, text: "Transcription paused at someone's request" };
    // #1278: the call ended with no line, so no agent was asked for its summary.
    case "call.nothing_to_summarize":
      return { icon: PhoneOff, text: "Nothing to summarize: no one spoke in this call" };
    // #1339: out of credits with billing enforced; the people go on talking, the agents leave.
    case "call.out_of_credits":
      return {
        icon: PhoneOff,
        text: "This workspace is out of credits: agents leave this call within 5 minutes, and new calls start without them",
      };
    // #1370 (ADR-0165): no one spoke for 10 minutes with billing enforced; the agents left, the people's call goes on.
    case "call.agents_idle":
      return {
        icon: PhoneOff,
        text: `No one spoke for ${event.payload.idleMinutes} minutes: agents left this call`,
      };
  }
  const person = event.payload.name;
  switch (event.type) {
    // #304: the texts of #3, P5; the screens of the suspension, with their design, are #310.
    case "member.suspended": {
      const lacking = event.payload.collections.map((collection) => collection.name).join(", ");
      return { icon: UserX, text: `${person} lost access to ${lacking} and is suspended` };
    }
    case "member.reinstated":
      return { icon: UserCheck, text: `${person} is back` };
    case "agent.added":
      return { icon: Bot, text: `${authorName} added ${event.payload.name}` };
    case "agent.removed":
      return { icon: BotOff, text: `${authorName} removed ${event.payload.name}` };
    // #757 (ADR-0082): who lacks access by count; the panel of agents names them (K5c).
    case "agent.suspended": {
      // ADR-0082: by name only the Collections the person reads; the others, counted.
      const hidden = event.payload.hiddenCollectionCount;
      const counted = `${hidden} ${hidden === 1 ? "Collection" : "Collections"}`;
      const named = event.payload.collections.map((collection) => collection.name);
      const lacking = [...named, ...(hidden === 0 ? [] : [named.length === 0 ? counted : `${counted} more`])].join(
        ", ",
      );
      const who = event.payload.userIds.length === 1 ? "a member" : `${event.payload.userIds.length} members`;
      return { icon: BotOff, text: `${event.payload.name} is suspended: ${who} can't read ${lacking}` };
    }
    case "agent.reinstated":
      return { icon: Bot, text: `${event.payload.name} is back` };
    case "member.added":
      // An Owner who joined on their own ("Join Room", #21) reads as any person joining.
      return event.author.id === event.payload.userId
        ? { icon: UserPlus, text: `${person} joined` }
        : { icon: UserPlus, text: `${authorName} added ${person}` };
    case "member.removed":
      return event.author.id === event.payload.userId
        ? { icon: LogOut, text: `${person} left the Room` }
        : { icon: UserMinus, text: `${authorName} removed ${person}` };
    case "member.promoted":
      return { icon: ShieldPlus, text: `${person} is now an admin` };
    case "member.demoted":
      return { icon: ShieldMinus, text: `${person} is no longer an admin` };
    default:
      return event satisfies never;
  }
}

/**
 * #1158 (ADR-0071, amended): Try again on the line of a run a person stopped or removed from the queue, as on the line
 * of one that failed (#233), for who the API says may; `failed` when the last try did not go through (#485).
 */
export type StopRetry = { onRetry: () => void; failed: boolean };

/**
 * pen.dev: Conversation / System line (Event=Added|Removed|Left|Promoted|Demoted, #138). A discreet centered line in
 * the conversation for an event of the Room that is not a message.
 */
export function SystemLine({
  event,
  authorName,
  agentName = "Agent",
  nameOfAgent,
  retry,
  callPlatform = null,
}: {
  event: SystemEvent;
  authorName: string;
  agentName?: string;
  /** #756: the name of the agent that brought a Collection in, or took it out. */
  nameOfAgent: (agentId: string) => string;
  /** #1158: only on the line of a stopped run that may still be tried again. */
  retry?: StopRetry | undefined;
  /** #1293: on the end of a call, where that call happened; null while the Room does not know. */
  callPlatform?: CallPlatform | null;
}) {
  const line = lineOf(event, authorName, agentName, nameOfAgent, callPlatform);
  if (!line) return null;
  const { icon: Icon, text, done } = line;
  return (
    <div role="note" className="flex flex-col items-center gap-0.5 py-1 text-xs leading-normal text-muted-foreground">
      <p className="flex items-center justify-center gap-1.5 text-xs leading-normal text-muted-foreground">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {text}
        {retry && (
          <button type="button" onClick={retry.onRetry} className="font-medium text-primary hover:underline">
            Try again
          </button>
        )}
      </p>
      {done?.map((action, index) => (
        <p key={`${index}-${action}`}>{action}</p>
      ))}
      {retry?.failed && <p className="text-destructive">Couldn't try this again. Try again in a moment.</p>}
    </div>
  );
}
