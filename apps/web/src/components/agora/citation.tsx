import { CircleAlert, ExternalLink } from "lucide-react";
import type { MouseEvent } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { type CitedSource, deletedLabelOf, locationOf, sourceNameOf } from "@/lib/citations.ts";
import { Badge } from "./badge.tsx";
import { SourceIcon } from "./source-icon.tsx";

const OPEN_LABELS = {
  notion: "Open in Notion",
  google_drive: "Open in Google Drive",
  file: "Open file",
  room_memory: "Open source message",
} as const;

// The card waits a moment so a pointer crossing the text does not open every citation it passes.
const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 150;

// pen.dev: Conversation / Citation, State=Default; Hover and Focus fill with the accent. The ring of Focus is the
// outline every link and button of the app has (index.css).
const NUMBER_CLASS =
  "mx-0.5 inline-flex h-5 items-center gap-1 rounded-sm border border-border bg-background px-1 align-middle text-11 leading-none font-medium text-foreground no-underline hover:border-accent hover:bg-accent hover:text-accent-foreground focus-visible:border-accent focus-visible:bg-accent focus-visible:text-accent-foreground";
// pen.dev: State=Missing (#285): no fill, the number muted and the icon dimmed; it has no hover look of its own.
const MISSING_CLASS =
  "mx-0.5 inline-flex h-5 items-center gap-1 rounded-sm border border-border px-1 align-middle text-11 leading-none font-medium text-muted-foreground";

/** Documents open in another tab without handing the Room's page to them. */
export const openInNewTab = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * pen.dev: Conversation / Citation (Source=…, State=Default|Hover|Focus) with Conversation / Citation card
 * (design/242-room-collections). The number inline after the passage it backs; hovering or focusing it opens the card
 * with the passage kept in the citation. Memory opens its source in the chat; documents open in another tab. A source with nothing to open
 * still shows its card; one deleted at the source (State=Missing, #285) says so and opens nothing.
 */
export function Citation({ cited }: { cited: CitedSource }) {
  const name = `Source ${cited.number}: ${cited.title}, ${sourceNameOf(cited)}`;
  const deletedLabel = deletedLabelOf(cited);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!cited.onOpen) return;
    event.preventDefault();
    cited.onOpen();
  };
  const target = cited.source === "room_memory" ? {} : openInNewTab;
  return (
    <HoverCard openDelay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS}>
      <HoverCardTrigger asChild>
        {cited.deleted ? (
          // #285: the document left its source; the number stays, so the reply still reads, and opens nothing.
          <button
            type="button"
            data-state="missing"
            aria-label={`${name}, ${deletedLabel.charAt(0).toLowerCase()}${deletedLabel.slice(1)}`}
            className={MISSING_CLASS}
          >
            <SourceIcon source={cited.source} className="opacity-50" />
            {cited.number}
          </button>
        ) : cited.href === null ? (
          // Nothing to open (a page its source gave no address for, a file without its id): focusing still shows the card.
          <button type="button" aria-label={name} className={NUMBER_CLASS}>
            <SourceIcon source={cited.source} />
            {cited.number}
          </button>
        ) : (
          <a aria-label={name} href={cited.href} {...target} onClick={onClick} className={NUMBER_CLASS}>
            <SourceIcon source={cited.source} />
            {cited.number}
          </a>
        )}
      </HoverCardTrigger>
      <HoverCardContent align="start" className="flex w-90 flex-col gap-3 p-4">
        <p className="flex items-center gap-2 text-xs leading-normal text-muted-foreground">
          <SourceIcon source={cited.source} />
          {locationOf(cited)}
        </p>
        <p className="text-sm leading-normal font-semibold">{cited.title}</p>
        <blockquote className="border-l-2 border-border pl-3 text-13 leading-normal whitespace-pre-wrap">
          {cited.snippet}
        </blockquote>
        {cited.deleted && (
          <div className="flex flex-col items-start gap-2">
            <Badge variant="destructive" icon={CircleAlert}>
              {deletedLabel}
            </Badge>
            <p className="text-xs leading-normal text-muted-foreground">
              This is the passage the agent read before the document was deleted.
            </p>
          </div>
        )}
        {cited.href !== null && (
          <a
            href={cited.href}
            {...target}
            onClick={onClick}
            className="flex items-center gap-1 self-start text-sm leading-normal text-primary hover:underline"
          >
            {OPEN_LABELS[cited.source]}
            {cited.source !== "room_memory" && <ExternalLink aria-hidden className="size-3.5" />}
          </a>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
