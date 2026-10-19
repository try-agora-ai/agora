import { ExternalLink } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { type CitedSource, SOURCE_NAMES } from "@/lib/citations.ts";
import { SourceIcon } from "./source-icon.tsx";

const OPEN_LABELS = { notion: "Open in Notion", google_drive: "Open in Google Drive", file: "Open file" } as const;

// The card waits a moment so a pointer crossing the text does not open every citation it passes.
const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 150;

// pen.dev: Conversation / Citation, State=Default; Hover and Focus fill with the accent. The ring of Focus is the
// outline every link and button of the app has (index.css).
const NUMBER_CLASS =
  "mx-0.5 inline-flex h-5 items-center gap-1 rounded-sm border border-border bg-background px-1 align-middle text-[11px] leading-none font-medium text-foreground no-underline hover:border-accent hover:bg-accent hover:text-accent-foreground focus-visible:border-accent focus-visible:bg-accent focus-visible:text-accent-foreground";

/** How a source opens: in another tab, without handing the Room's page to it. */
export const openInNewTab = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * pen.dev: Conversation / Citation (Source=…, State=Default|Hover|Focus) with Conversation / Citation card
 * (design/242-room-collections). The number inline after the passage it backs; hovering or focusing it opens the card
 * with the passage kept in the citation, and a click opens the origin in another tab. A source with nothing to open
 * still shows its card.
 */
export function Citation({ cited }: { cited: CitedSource }) {
  const label = `Source ${cited.number}: ${cited.title}, ${SOURCE_NAMES[cited.source]}`;
  return (
    <HoverCard openDelay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS}>
      <HoverCardTrigger asChild>
        {cited.href === null ? (
          // Nothing to open (a page its source gave no address for, a file without its id): focusing still shows the card.
          <button type="button" aria-label={label} className={NUMBER_CLASS}>
            <SourceIcon source={cited.source} />
            {cited.number}
          </button>
        ) : (
          <a aria-label={label} href={cited.href} {...openInNewTab} className={NUMBER_CLASS}>
            <SourceIcon source={cited.source} />
            {cited.number}
          </a>
        )}
      </HoverCardTrigger>
      <HoverCardContent align="start" className="flex w-90 flex-col gap-3 p-4">
        <p className="flex items-center gap-2 text-xs leading-normal text-muted-foreground">
          <SourceIcon source={cited.source} />
          {SOURCE_NAMES[cited.source]}
        </p>
        <p className="text-sm leading-normal font-semibold">{cited.title}</p>
        <blockquote className="border-l-2 border-border pl-3 text-13 leading-normal whitespace-pre-wrap">
          {cited.snippet}
        </blockquote>
        {cited.href !== null && (
          <a
            href={cited.href}
            {...openInNewTab}
            className="flex items-center gap-1 self-start text-sm leading-normal text-primary hover:underline"
          >
            {OPEN_LABELS[cited.source]}
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
