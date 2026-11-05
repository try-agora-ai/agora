import { Files, Server } from "lucide-react";
import { cn } from "@/lib/utils.ts";

export type Provider = "notion" | "google_drive" | "files" | "linear" | "mcp_server";

/**
 * #889: the real logos of public/assets/providers, with their origin and terms in its README. Unchanged, so without a
 * tile of ours: the one Notion needs on a dark surface is in its file, as in Add tools.
 */
export const PROVIDER_LOGOS = {
  notion: "/assets/providers/notion.svg",
  google_drive: "/assets/providers/google-drive.png",
} as const;

const SIZES = { default: "size-10", small: "size-8", catalog: "size-6" } as const;

/**
 * pen.dev: Library / Provider mark (Provider=Notion|Google Drive|Files), design/240-library-connections, and
 * (Provider=Linear|MCP server), design/379-tools. The mark of the provider beside its Connection or Tool: the logo of
 * Notion and Google Drive, and the tokens for the rest. Small is the 32 px of Library / Tool option; catalog, the 24 px
 * of Add tools, which every screen of Connections uses (#889).
 */
export function ProviderMark({ provider, size = "default" }: { provider: Provider; size?: keyof typeof SIZES }) {
  const icon = size === "catalog" ? "size-4" : "size-5";
  return (
    <span
      aria-hidden
      data-provider={provider}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md",
        SIZES[size],
        (provider === "files" || provider === "mcp_server") && "border border-border bg-muted text-muted-foreground",
        provider === "linear" && "bg-primary text-lg leading-none font-bold text-primary-foreground",
      )}
    >
      {(provider === "notion" || provider === "google_drive") && (
        <img src={PROVIDER_LOGOS[provider]} alt="" className="size-full" />
      )}
      {provider === "files" && <Files className={icon} />}
      {provider === "linear" && "L"}
      {provider === "mcp_server" && <Server className={icon} />}
    </span>
  );
}
