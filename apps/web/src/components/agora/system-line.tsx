import type { RoomEvent } from "@agora/contracts";
import {
  Bot,
  BotOff,
  LayersMinus,
  LayersPlus,
  LogOut,
  type LucideIcon,
  Pencil,
  ShieldMinus,
  ShieldPlus,
  UserMinus,
  UserPlus,
  UserX,
} from "lucide-react";

type SystemEvent = Exclude<RoomEvent, { type: "message.posted" | "run.state_changed" | "run.dismissed" }>;

/**
 * What a change of members (#14), of agents (#17), of Collections (#248) or of the Room's name (#115) reads as in the
 * conversation, and the icon of its kind (pen.dev Event=…; the rename has no design of its own and follows the others).
 * The Collections' lines are design/242-room-collections: `layers-minus` where the pen.dev's Lucide only had
 * `circle-minus`.
 */
/** "A", "A and B", "A, B and C": the names of the Collections, as a sentence says them. */
function listOf(collections: Array<{ name: string }>): string {
  const names = collections.map((collection) => collection.name);
  const last = names.pop() ?? "";
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
}

function lineOf(event: SystemEvent, authorName: string): { icon: LucideIcon; text: string } {
  if (event.type === "room.renamed") {
    return { icon: Pencil, text: `${authorName} renamed the Room to ${event.payload.name}` };
  }
  if (event.type === "collection.added") {
    return { icon: LayersPlus, text: `${authorName} added the Collection ${event.payload.name}` };
  }
  if (event.type === "collection.removed") {
    return { icon: LayersMinus, text: `${authorName} removed the Collection ${event.payload.name}` };
  }
  const person = event.payload.name;
  switch (event.type) {
    // #303, #304: design/299-room-access, decision 7 (pending the founder's approval); `user-x`.
    case "member.suspended":
      return { icon: UserX, text: `${person} lost access to ${listOf(event.payload.collections)} and is suspended` };
    case "agent.added":
      return { icon: Bot, text: `${authorName} added ${event.payload.name}` };
    case "agent.removed":
      return { icon: BotOff, text: `${authorName} removed ${event.payload.name}` };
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
 * pen.dev: Conversation / System line (Event=Added|Removed|Left|Promoted|Demoted, #138). A discreet centered line in
 * the conversation for an event of the Room that is not a message.
 */
export function SystemLine({ event, authorName }: { event: SystemEvent; authorName: string }) {
  const { icon: Icon, text } = lineOf(event, authorName);
  return (
    <p
      role="note"
      className="flex items-center justify-center gap-1.5 py-1 text-xs leading-normal text-muted-foreground"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {text}
    </p>
  );
}
