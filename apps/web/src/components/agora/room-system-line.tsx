import type { RoomEvent } from "@agora/contracts";

type MemberChange = Exclude<RoomEvent, { type: "message.posted" }>;

/** What a change of members reads as in the conversation (#14). */
function lineOf(event: MemberChange, authorName: string): string {
  const person = event.payload.name;
  switch (event.type) {
    case "member.added":
      return `${authorName} added ${person}`;
    case "member.removed":
      return event.author.id === event.payload.userId ? `${person} left the Room` : `${authorName} removed ${person}`;
    case "member.promoted":
      return `${person} is now an admin`;
    case "member.demoted":
      return `${person} is no longer an admin`;
    default:
      return event satisfies never;
  }
}

/** A discreet line in the conversation for an event of the Room that is not a message. */
export function RoomSystemLine({ event, authorName }: { event: MemberChange; authorName: string }) {
  return (
    <p role="note" className="text-center text-xs leading-[18px] text-muted-foreground">
      {lineOf(event, authorName)}
    </p>
  );
}
