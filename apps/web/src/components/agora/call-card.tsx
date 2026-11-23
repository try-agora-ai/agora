import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CallCard as Card } from "@/lib/call-cards.ts";
import { callNameOf } from "@/lib/meeting-platform.ts";
import { CallPlatformIcon } from "./call-platform-icon.tsx";

/**
 * #1043: a call in the chat, named by where it happens (#1293), as one compact card where it started: its lines are read in Calls, in Room details, which
 * the card opens at the call. The agents' answers in the call and its summary stay messages of the Room.
 */
export function CallCard({ card, onOpen }: { card: Card; onOpen: (callId: string, trigger: HTMLElement) => void }) {
  return (
    <button
      type="button"
      onClick={(event) => onOpen(card.callId, event.currentTarget)}
      className="flex w-full items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-13 leading-5 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <CallPlatformIcon platform={card.platform} />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{callNameOf(card.platform)}</span>
        <span className="text-muted-foreground">
          {" · "}
          {card.lines === 1 ? "1 line" : `${card.lines} lines`}
          {" · "}Open in Calls
        </span>
      </span>
      {card.live && <Badge>Live</Badge>}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
