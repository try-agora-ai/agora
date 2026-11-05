import type { AttachmentResponse } from "@agora/contracts";
import { BookOpen, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useAfter } from "@/hooks/use-after.ts";
import type { CitedSource } from "@/lib/citations.ts";
import { formatTime } from "@/lib/date-format.ts";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { Mention } from "./mention.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { RenderBoundary } from "./render-boundary.tsx";
import { RunSteps } from "./run-steps.tsx";

/** Where a mention sits in the text of a message (#17). */
type MentionSpan = { start: number; end: number; type: "agent" | "user"; id: string };

/**
 * pen.dev Side, Actor and State of Conversation / Message bubble: the person's own messages are Side=End,
 * Actor=Self, and only they have a delivery state; everyone else's are Side=Start, and only they can mention the reader.
 */
type Variant =
  | { side: "start"; actor: "person" | "agent"; state: "default" | "mentionsYou" }
  | { side: "end"; actor: "self"; state: "default" }
  /** An own message without a seq yet, with when it was written. */
  | { side: "end"; actor: "self"; state: "sending"; writtenAt: number }
  | { side: "end"; actor: "self"; state: "notSent"; onRetry: () => void };

type Props = Variant & {
  authorName: string;
  text: string;
  /** The mentions in the text (#17); each shows highlighted, with the name `nameOf` gives, or as it was written. */
  mentionSpans?: MentionSpan[];
  runLabel?: ((agentId: string) => ReactNode) | undefined;
  nameOf?: (mention: { type: "agent" | "user"; id: string }) => string | undefined;
  /** Above the message: the quote of the request an agent's reply answers (#19). */
  quote?: ReactNode;
  /** Its seq, for the quote that leads to it. */
  seq?: number;
  /** Reached from a quote: marked for a moment. */
  highlighted?: boolean;
  /** The sources an agent's reply cites (#250), by number; a reply without them shows no list of sources. */
  citations?: CitedSource[];
  /** #435: the version of the agent that wrote the reply; a reply written before it travelled with it has none. */
  agentVersion?: number | undefined;
  /** #435: "N sources", which opens the reply's sources in Room context. */
  onSources?: ((trigger: HTMLButtonElement) => void) | undefined;
  /** #687: whether Room context shows this reply's sources now, and the id of that list. */
  sourcesShown?: { expanded: boolean; controls: string } | undefined;
  /** #666: an agent's reply: when it was posted and, once read, its run's duration and steps. */
  reply?: { at: string; run?: Parameters<typeof RunSteps>[0] | undefined };
  /** #709: the files the message went with, each with the address that opens it. */
  attachments?: Array<AttachmentResponse & { href: string }> | undefined;
};

/**
 * The text with each mention as a highlighted piece. The name is the current one when known, so a renamed agent shows
 * its new name in old messages (#16); otherwise the text as written.
 */
function withMentions(text: string, spans: MentionSpan[], nameOf: Props["nameOf"], runLabel: Props["runLabel"]) {
  const parts = [];
  let from = 0;
  for (const span of spans) {
    if (span.start < from || span.end > text.length) continue;
    if (span.start > from) parts.push(text.slice(from, span.start));
    const name = nameOf?.(span);
    parts.push(
      <span key={span.start}>
        <Mention kind={span.type === "agent" ? "agent" : "person"} place="message">
          {name === undefined ? text.slice(span.start, span.end) : `@${name}`}
        </Mention>
        {span.type === "agent" && runLabel?.(span.id)}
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
 * pen.dev: Conversation / Message bubble (design/spike-pen/build-lib.mjs, ADR-0028). Others' messages show the name
 * over a light bubble with the avatar on the left; own messages use the darker bubble with the avatar on the right and
 * the name only for screen readers. Under an own message without a seq: Sending…, or Not sent · Try again with a red border.
 */
export function MessageBubble(props: Props) {
  if (props.actor !== "agent") return <MessageContent {...props} />;
  return (
    <RenderBoundary scope="message">
      <MessageContent {...props} />
    </RenderBoundary>
  );
}

function MessageContent(props: Props) {
  const {
    side,
    actor,
    state,
    authorName,
    text,
    mentionSpans = [],
    nameOf,
    runLabel,
    quote,
    seq,
    highlighted = false,
    citations = [],
    agentVersion,
    onSources,
    sourcesShown,
    reply,
    attachments = [],
  } = props;
  const agent = actor === "agent";
  // pen.dev: the agent's bubble overrides the initials of People / Avatar, Kind=Agent, to the foreground (#176).
  const avatar = agent ? (
    <Avatar kind="agent" name={authorName} className="text-foreground" />
  ) : (
    <Avatar kind="person" name={authorName} />
  );
  return (
    <article
      data-side={side}
      data-seq={seq}
      data-actor={actor}
      data-state={state}
      data-mentions-you={state === "mentionsYou" ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "flex flex-col gap-1 rounded-lg transition-colors",
        // Reached from a reply's quote (#19): the request shows marked for a moment.
        highlighted && "bg-accent px-2",
      )}
    >
      {/* The quote sits over the bubble, past the avatar (pen.dev, Answer arrived). */}
      {quote && <div className="flex pl-10">{quote}</div>}
      <div className={cn("flex items-start gap-2", side === "end" && "justify-end")}>
        {side === "start" && avatar}
        {/* #111: the bubble hugs its text up to 540 px, or 80% of the conversation on narrow screens. */}
        <div className={cn("flex max-w-[min(--spacing(135),80%)] flex-col gap-1", side === "end" && "items-end")}>
          <div
            className={cn(
              "flex max-w-full flex-col gap-2 rounded-lg px-5 py-3",
              side === "end" ? "bg-message-own" : "bg-muted",
              state === "notSent" && "border border-destructive",
              // pen.dev: Conversation / Message bubble, State=Mentions you (#17): a ring of the primary color.
              state === "mentionsYou" && "ring-1 ring-primary",
            )}
          >
            {state === "mentionsYou" && <span className="sr-only">Mentions you</span>}
            {agent ? (
              <div className="flex flex-col gap-0.5">
                <p className="flex items-center gap-2 text-13 leading-5 font-medium">
                  {authorName}
                  <Badge variant="agent">Agent</Badge>
                  {/* agora-design-system, `message-version` (#435): the version that wrote it, not the agent's current. */}
                  {agentVersion !== undefined && (
                    <span
                      title={`The version of ${authorName} that wrote this reply`}
                      className="text-xs font-normal text-muted-foreground"
                    >
                      v{agentVersion}
                    </span>
                  )}
                  {reply && (
                    <time dateTime={reply.at} className="text-xs leading-normal font-normal text-muted-foreground">
                      {formatTime(new Date(reply.at))}
                    </time>
                  )}
                </p>
                {reply?.run && <RunSteps {...reply.run} />}
              </div>
            ) : (
              <p className={cn("text-13 leading-5 font-medium", side === "end" && "sr-only")}>{authorName}</p>
            )}
            {agent ? (
              // #314: an agent's reply reads as Markdown; a line break the model wrote still breaks the line.
              <div
                data-testid="message-text"
                className="flex min-w-0 flex-col gap-2 text-sm leading-normal break-words whitespace-pre-line"
              >
                <MessageMarkdown text={text} citations={citations} />
              </div>
            ) : text === "" ? null /* #709: a message of files only has no text to show. */ : (
              <p data-testid="message-text" className="text-sm leading-normal break-words whitespace-pre-wrap">
                {mentionSpans.length > 0 ? withMentions(text, mentionSpans, nameOf, runLabel) : text}
              </p>
            )}
            {/* Prototype: the message's files as outline badges under the text (#709); each opens in a new tab. */}
            {attachments.length > 0 && (
              <ul aria-label="Attachments" className="flex flex-wrap gap-1.5">
                {attachments.map((attachment) => (
                  <li key={attachment.id}>
                    <a
                      href={attachment.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium break-all hover:bg-accent"
                    >
                      {attachment.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {/* agora-design-system, `evidence-toggle` (#435): the sources folded to their count, listed in Room context;
                the chips in the text stay. */}
            {citations.length > 0 && (
              <button
                type="button"
                onClick={(event) => onSources?.(event.currentTarget)}
                aria-expanded={sourcesShown?.expanded ?? false}
                aria-controls={sourcesShown?.expanded ? sourcesShown.controls : undefined}
                className="flex w-fit items-center gap-1.5 text-xs leading-5 text-muted-foreground hover:text-foreground"
              >
                <BookOpen aria-hidden className="size-3.5" />
                {citations.length === 1 ? "1 source" : `${citations.length} sources`}
                <ChevronRight aria-hidden className="size-3.5" />
              </button>
            )}
          </div>
          {props.state === "sending" && <Sending writtenAt={props.writtenAt} />}
          {props.state === "notSent" && (
            <p className="flex items-center gap-1.5 text-xs leading-normal">
              <span className="font-medium text-destructive">Not sent</span>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <Button variant="link" size="sm" className="h-auto p-0 text-xs font-medium" onClick={props.onRetry}>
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
  return slow ? <p className="text-xs leading-normal text-muted-foreground">Sending…</p> : null;
}
