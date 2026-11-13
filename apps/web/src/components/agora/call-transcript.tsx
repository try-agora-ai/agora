import { Mic } from "lucide-react";
import type { CallUtterance } from "@/lib/call-transcript.ts";

/**
 * #1043: what was said in a Google Meet call, consecutive lines of one call in a single card, each by the name the call
 * shows. The agents' answers in the call are their own messages in the Room, outside this card.
 */
export function CallTranscript({ lines }: { lines: readonly CallUtterance[] }) {
  return (
    <section
      aria-label="Call transcript"
      className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3"
    >
      <p className="text-xs leading-normal font-medium text-muted-foreground">Call transcript</p>
      <ul className="flex flex-col gap-1.5">
        {lines.map((line) => (
          <li key={line.seq} className="flex gap-2 text-sm leading-normal">
            <Mic aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1 break-words">
              <span className="font-medium">{line.payload.speaker.name}:</span> {line.payload.text}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
