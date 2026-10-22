import { CircleAlert, ExternalLink } from "lucide-react";
import { type CitedSource, DELETED_LABELS, locationOf } from "@/lib/citations.ts";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";
import { openInNewTab } from "./citation.tsx";
import { SourceIcon } from "./source-icon.tsx";

/**
 * pen.dev: Conversation / Source item (Source=…, State=Default, design/242-room-collections). One source in "Sources",
 * at the end of an agent's reply: its number, icon, title and where it is; a click opens the origin, as the citation.
 * State=Missing (#285): a document deleted at the source is muted, with the badge in place of the open icon, and opens
 * nothing.
 */
export function SourceItem({ cited }: { cited: CitedSource }) {
  const content = (
    <>
      <span className="w-3 shrink-0 text-xs leading-normal font-medium text-muted-foreground">{cited.number}</span>
      <SourceIcon source={cited.source} className={cn(cited.deleted && "opacity-50")} />
      <span className={cn("truncate text-13 leading-normal font-medium", cited.deleted && "text-muted-foreground")}>
        {cited.title}
      </span>
      <span className="flex-1 truncate text-xs leading-normal text-muted-foreground">{locationOf(cited)}</span>
      {cited.deleted ? (
        <Badge variant="destructive" icon={CircleAlert}>
          {DELETED_LABELS[cited.source]}
        </Badge>
      ) : (
        cited.href !== null && <ExternalLink aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
    </>
  );
  const row = "flex h-7 min-w-0 items-center gap-2 rounded-sm px-1";
  return (
    <li>
      {cited.href === null ? (
        <span className={row}>{content}</span>
      ) : (
        <a href={cited.href} {...openInNewTab} className={cn(row, "hover:bg-accent")}>
          {content}
        </a>
      )}
    </li>
  );
}
