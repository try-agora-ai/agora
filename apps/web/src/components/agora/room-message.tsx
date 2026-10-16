import type { ReactNode } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useAfter } from "@/hooks/use-after.ts";
import { initialsOf } from "@/lib/initials.ts";
import { cn } from "@/lib/utils.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { Badge } from "./badge.tsx";

/** Where a mention sits in the text of a message (#17). */
type MentionSpan = { start: number; end: number; type: "agent" | "user"; id: string };

type Props = {
  /** `end` for the person's own messages, `start` for everyone else's. */
  side: "start" | "end";
  authorName: string;
  text: string;
  /** Only for an own message without a seq yet, with when it was written. */
  delivery?: { status: "sending" | "failed"; writtenAt: number; onRetry: () => void };
  /** The mentions in the text (#17); each shows highlighted, with the name `nameOf` gives, or as it was written. */
  mentionSpans?: MentionSpan[];
  nameOf?: (mention: { type: "agent" | "user"; id: string }) => string | undefined;
  /** The message mentions the person reading: it gets a highlight of its own. */
  mentionsYou?: boolean;
  /** pen.dev Actor: a person's message, or an agent's reply (#19), with the agent's avatar and badge. */
  actor?: "person" | "agent";
  /** Above the message: the quote of the request an agent's reply answers (#19). */
  quote?: ReactNode;
  /** Its seq, for the quote that leads to it. */
  seq?: number;
  /** Reached from a quote: marked for a moment. */
  highlighted?: boolean;
};

/**
 * The text with each mention as a highlighted piece. The name is the current one when known, so a renamed agent shows
 * its new name in old messages (#16); otherwise the text as written.
 */
function withMentions(text: string, spans: MentionSpan[], nameOf: Props["nameOf"]) {
  const parts = [];
  let from = 0;
  for (const span of spans) {
    if (span.start < from || span.end > text.length) continue;
    if (span.start > from) parts.push(text.slice(from, span.start));
    const name = nameOf?.(span);
    parts.push(
      <span key={span.start} className="inline-flex items-baseline gap-1">
        <span data-mention={span.type} className="rounded-sm bg-accent px-0.5 font-medium text-accent-foreground">
          {name === undefined ? text.slice(span.start, span.end) : `@${name}`}
        </span>
        {span.type === "agent" && <AgentBadge />}
      </span>,
    );
    from = span.end;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

// Founder's decision (#111): a quick send shows nothing, so it does not blink; Sending… only after this long.
const SLOW_SEND_MS = 1_000;

/**
 * Figma: Conversation / Message bubble (380:23278). Others' messages show the name over a light bubble with the
 * avatar on the left; own messages use the darker bubble with the avatar on the right and the name only for screen
 * readers. Under an own message without a seq: Sending…, or Not sent · Try again with a red border.
 */
export function RoomMessage({
  side,
  authorName,
  text,
  delivery,
  mentionSpans = [],
  nameOf,
  mentionsYou = false,
  actor = "person",
  quote,
  seq,
  highlighted = false,
}: Props) {
  const agent = actor === "agent";
  const avatar = (
    <Avatar className="after:hidden">
      {/* pen.dev People / Avatar, Kind=Agent: the agent's tint (#176). */}
      <AvatarFallback
        className={cn("text-xs leading-[18px] text-foreground", agent ? "bg-agent-tint" : "bg-secondary")}
      >
        {initialsOf(authorName)}
      </AvatarFallback>
    </Avatar>
  );
  return (
    <article
      data-side={side}
      data-seq={seq}
      data-actor={actor}
      data-mentions-you={mentionsYou ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "flex flex-col gap-1 rounded-lg transition-colors",
        // Reached from a reply's quote (#19): the request shows marked for a moment.
        highlighted && "bg-accent",
      )}
    >
      {/* The quote sits over the bubble, past the avatar (pen.dev, Answer arrived). */}
      {quote && <div className="flex pl-10">{quote}</div>}
      <div className={cn("flex items-start gap-2", side === "end" && "justify-end")}>
        {side === "start" && avatar}
        {/* #111: the bubble hugs its text up to 540 px, or 80% of the conversation on narrow screens. */}
        <div className={cn("flex max-w-[min(540px,80%)] flex-col gap-1", side === "end" && "items-end")}>
          <div
            className={cn(
              "flex max-w-full flex-col gap-2 rounded-lg px-5 py-3",
              side === "end" ? "bg-secondary" : "bg-muted",
              delivery?.status === "failed" && "border border-destructive",
              // pen.dev: Conversation / Message bubble, State=Mentions you (#17): a ring of the primary color.
              mentionsYou && "ring-1 ring-primary",
            )}
          >
            {mentionsYou && <span className="sr-only">Mentions you</span>}
            {agent ? (
              <p className="flex items-center gap-2 text-[13px] leading-5 font-medium">
                {authorName}
                <Badge variant="agent">Agent</Badge>
              </p>
            ) : (
              <p className={cn("text-[13px] leading-5 font-medium", side === "end" && "sr-only")}>{authorName}</p>
            )}
            <p data-testid="message-text" className="text-sm leading-[21px] break-words whitespace-pre-wrap">
              {mentionSpans.length > 0 ? withMentions(text, mentionSpans, nameOf) : text}
            </p>
          </div>
          {delivery?.status === "sending" && <Sending writtenAt={delivery.writtenAt} />}
          {delivery?.status === "failed" && (
            <p className="flex items-center gap-1.5 text-xs leading-[18px]">
              <span className="font-medium text-destructive">Not sent</span>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <Button variant="link" size="sm" className="h-auto p-0 text-xs font-medium" onClick={delivery.onRetry}>
                Try again
              </Button>
            </p>
          )}
        </div>
        {side === "end" && avatar}
      </div>
    </article>
  );
}

function Sending({ writtenAt }: { writtenAt: number }) {
  const slow = useAfter(writtenAt, SLOW_SEND_MS);
  return slow ? <p className="text-xs leading-[18px] text-muted-foreground">Sending…</p> : null;
}
