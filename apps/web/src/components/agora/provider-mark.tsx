import { Files, Server, Triangle } from "lucide-react";
import { cn } from "@/lib/utils.ts";

export type Provider = "notion" | "google_drive" | "files" | "linear" | "mcp_server";

/**
 * pen.dev: Library / Provider mark (Provider=Notion|Google Drive|Files), design/240-library-connections, and
 * (Provider=Linear|MCP server), design/379-tools. The mark of the provider beside its Connection or Tool, drawn with the
 * tokens as the design's placeholder: the code has no `Logo / Provider / <brand>` yet (docs/DESIGN.md). Small is the
 * 32 px of Library / Tool option.
 */
export function ProviderMark({ provider, size = "default" }: { provider: Provider; size?: "default" | "small" }) {
  return (
    <span
      aria-hidden
      data-provider={provider}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md",
        size === "default" ? "size-10" : "size-8",
        provider === "notion" && "bg-foreground text-xl leading-none font-bold text-background",
        provider === "google_drive" && "bg-accent text-accent-foreground",
        (provider === "files" || provider === "mcp_server") && "border border-border bg-muted text-muted-foreground",
        provider === "linear" && "bg-primary text-xl leading-none font-bold text-primary-foreground",
      )}
    >
      {provider === "notion" && "N"}
      {provider === "google_drive" && <Triangle className="size-5" />}
      {provider === "files" && <Files className="size-5" />}
      {provider === "linear" && "L"}
      {provider === "mcp_server" && <Server className="size-5" />}
    </span>
  );
}
