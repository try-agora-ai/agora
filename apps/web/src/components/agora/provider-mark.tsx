import { Files, Triangle } from "lucide-react";
import { cn } from "@/lib/utils.ts";

export type Provider = "notion" | "google_drive" | "files";

/**
 * pen.dev: Library / Provider mark (Provider=Notion|Google Drive|Files), design/240-library-connections. The mark of
 * the provider beside its Connection, drawn with the tokens as the design's placeholder: the code has no
 * `Logo / Provider / <brand>` yet (docs/DESIGN.md).
 */
export function ProviderMark({ provider }: { provider: Provider }) {
  return (
    <span
      aria-hidden
      data-provider={provider}
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-md",
        provider === "notion" && "bg-foreground text-xl leading-none font-bold text-background",
        provider === "google_drive" && "bg-accent text-accent-foreground",
        provider === "files" && "border border-border bg-muted text-muted-foreground",
      )}
    >
      {provider === "notion" && "N"}
      {provider === "google_drive" && <Triangle className="size-5" />}
      {provider === "files" && <Files className="size-5" />}
    </span>
  );
}
