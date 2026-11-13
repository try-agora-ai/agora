import { ChevronRight, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CallCard as Card } from "@/lib/call-cards.ts";

/**
 * #1043: a Google Meet call in the chat, as one compact card where it started: its lines are read in Meetings, which
 * the card opens at the call. The agents' answers in the call and its summary stay messages of the Room.
 */
export function CallCard({ card, onOpen }: { card: Card; onOpen: (callId: string, trigger: HTMLElement) => void }) {
  return (
    <button
      type="button"
      onClick={(event) => onOpen(card.callId, event.currentTarget)}
      className="flex w-full items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-13 leading-5 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Video aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Google Meet call</span>
        <span className="text-muted-foreground">
          {" · "}
          {card.lines === 1 ? "1 line" : `${card.lines} lines`}
          {" · "}Open in Meetings
        </span>
      </span>
      {card.live && <Badge>Live</Badge>}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
