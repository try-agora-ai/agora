import type { RoomEvent } from "@agora/contracts";
import { Bot, BotOff, LogOut, type LucideIcon, ShieldMinus, ShieldPlus, UserMinus, UserPlus } from "lucide-react";

type RoomChange = Exclude<RoomEvent, { type: "message.posted" }>;

/**
 * What a change of members (#14) or of agents (#17) reads as in the conversation, and the icon of its kind (pen.dev
 * Event=…; the agent lines are not drawn yet and follow the members').
 */
function lineOf(event: RoomChange, authorName: string): { icon: LucideIcon; text: string } {
  const person = event.payload.name;
  switch (event.type) {
    case "agent.added":
      return { icon: Bot, text: `${authorName} added ${event.payload.name}` };
    case "agent.removed":
      return { icon: BotOff, text: `${authorName} removed ${event.payload.name}` };
    case "member.added":
      return { icon: UserPlus, text: `${authorName} added ${person}` };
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
export function SystemLine({ event, authorName }: { event: RoomChange; authorName: string }) {
  const { icon: Icon, text } = lineOf(event, authorName);
  return (
    <p
      role="note"
      className="flex items-center justify-center gap-1.5 py-1 text-xs leading-[18px] text-muted-foreground"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {text}
    </p>
  );
}
