import type { RoomResponse } from "@agora/contracts";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/**
 * Figma: Journey / 01 / Room ready, without messages. The composer (Conversation / Composer) stays disabled
 * until sending messages is built.
 */
export function RoomView({ room }: { room: RoomResponse }) {
  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <header className="flex h-13 items-center gap-3">
        <h1 className="flex-1 truncate text-lg leading-[27px] font-semibold">{room.name}</h1>
      </header>
      <section aria-label="Conversation" className="flex-1" />
      <div className="flex h-28 flex-col gap-4 rounded-[var(--composer-radius)] border border-border p-4">
        <Textarea
          aria-label="Message"
          placeholder={`Message ${room.name}…`}
          disabled
          className="min-h-0 flex-1 resize-none rounded-none border-0 p-0 text-sm leading-[21px] shadow-none focus-visible:ring-0 disabled:bg-transparent"
        />
        <div className="flex h-9 items-center justify-end">
          <Button size="icon" className="size-9 rounded-[10px]" aria-label="Send message" disabled>
            <ArrowUp className="size-5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
