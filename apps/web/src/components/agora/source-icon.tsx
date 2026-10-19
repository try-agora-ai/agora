import { FileText, Triangle } from "lucide-react";
import type { Source } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";

/**
 * pen.dev: Conversation / Source icon (Source=Notion|Google Drive|File, design/242-room-collections). The mark of the
 * source at the size of text, drawn with the tokens as the design's placeholder: the code has no `Logo / Provider /
 * <brand>` yet (docs/DESIGN.md).
 */
export function SourceIcon({ source, className }: { source: Source; className?: string }) {
  return (
    <span
      aria-hidden
      data-source={source}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm",
        source === "notion" && "bg-foreground text-[10px] leading-none font-bold text-background",
        source === "google_drive" && "bg-accent text-accent-foreground",
        source === "file" && "border border-border bg-background text-muted-foreground",
        className,
      )}
    >
      {source === "notion" && "N"}
      {source === "google_drive" && <Triangle className="size-2.5" />}
      {source === "file" && <FileText className="size-2.5" />}
    </span>
  );
}
