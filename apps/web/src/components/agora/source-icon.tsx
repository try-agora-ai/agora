import { FileText } from "lucide-react";
import type { Source } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";
import { PROVIDER_LOGOS } from "./provider-mark.tsx";

/**
 * pen.dev: Conversation / Source icon (Source=Notion|Google Drive|File, design/242-room-collections). The mark of the
 * source at the size of text: the logo of the provider (#889), and the tokens for a file, which is ours.
 */
export function SourceIcon({ source, className }: { source: Source; className?: string }) {
  return (
    <span
      aria-hidden
      data-source={source}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm",
        (source === "file" || source === "room_memory") && "border border-border bg-background text-muted-foreground",
        className,
      )}
    >
      {source === "file" || source === "room_memory" ? (
        <FileText className="size-2.5" />
      ) : (
        <img src={PROVIDER_LOGOS[source]} alt="" className="size-full" />
      )}
    </span>
  );
}
