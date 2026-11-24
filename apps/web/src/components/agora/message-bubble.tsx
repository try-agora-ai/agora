import type { AttachmentResponse } from "@agora/contracts";
import { BookOpen, ChevronRight, Copy, Ellipsis, Link } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAfter } from "@/hooks/use-after.ts";
import { type CitedSource, piecesOf } from "@/lib/citations.ts";
import { formatTime } from "@/lib/date-format.ts";
import { cn } from "@/lib/utils.ts";
import { AttachmentCard, isImage } from "./attachment-card.tsx";
import { AuthorCard, type AuthorCardSubject } from "./author-card.tsx";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { Mention } from "./mention.tsx";
import { MessageAction } from "./message-actions.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { RenderBoundary } from "./render-boundary.tsx";
import { RunSteps } from "./run-steps.tsx";

/** Where a mention sits in the text of a message (#17). */
type MentionSpan = { start: number; end: number; type: "agent" | "user"; id: string };

/**
 * The side is who is reading: their own messages at the end, everyone else's on the left reading axis (#873, #851).
 * Only own messages have a delivery state, and only others can mention the reader.
 */
type Variant =
  | { side: "start"; actor: "person" | "agent"; state: "default" | "mentionsYou" }
  | { side: "end"; actor: "self"; state: "default" }
  /** An own message without a seq yet, with when it was written. */
  | { side: "end"; actor: "self"; state: "sending"; writtenAt: number }
  | { side: "end"; actor: "self"; state: "notSent"; onRetry: () => void };

type Props = Variant & {
  authorName: string;
  agentId?: string | undefined;
  /** ADR-0137 (#1203): a person author's provider photo, beside their message; the initials without one. */
  authorPhoto?: PersonPhoto | undefined;
  at?: string;
  continuation?: boolean;
  text: string;
  /** The mentions in the text (#17); each shows highlighted, with the name `nameOf` gives, or as it was written. */
  mentionSpans?: MentionSpan[];
  /** #873: under the bubble and out of the text: the runs of this message still waiting. */
  below?: ReactNode;
  reactions?: ReactNode;
  /** #1304: the first action of the bar, "Add reaction", for whoever can react; absent, the bar has none. */
  addReaction?: ReactNode;
  nameOf?: (mention: { type: "agent" | "user"; id: string }) => string | undefined;
  /** Above the message: the quote of the request an agent's reply answers (#19). */
  quote?: ReactNode;
  /** Its seq, for the quote that leads to it. */
  seq?: number;
  /** Reached from a quote: marked for a moment. */
  highlighted?: boolean;
  /** #1233: the full address of the message, which "Copy link" copies; a message without one has no link. */
  link?: string | undefined;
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
  /** ADR-0123: a request a Routine sent in its creator's name, marked with the Routine's name. */
  routineName?: string | undefined;
  /** #1235: who the author is, opened from their name or face; absent, neither opens anything. */
  authorCard?: AuthorCardSubject | undefined;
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
      <span key={span.start}>
        <Mention kind={span.type === "agent" ? "agent" : "person"} place="message">
          {name === undefined ? text.slice(span.start, span.end) : `@${name}`}
        </Mention>
      </span>,
    );
    from = span.end;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

// ADR-0067: a backslash escaping a citation belongs to the hidden marker; paired backslashes remain Markdown.
function copyableAgentText(text: string): string {
  let copied = "";
  for (const piece of piecesOf(text)) {
    if (piece.kind === "text") {
      copied += piece.text;
    } else {
      let escaped = false;
      for (let at = copied.length - 1; copied[at] === "\\"; at--) escaped = !escaped;
      if (escaped) copied = copied.slice(0, -1);
    }
  }
  return copied;
}

/** #1304: how long the bar says "Copied" or "Link copied" in place of its actions. */
const COPIED_MS = 1_500;

// Founder's decision (#111): a quick send shows nothing, so it does not blink; Sending… only after this long.
const SLOW_SEND_MS = 1_000;

/** #851: others share a left reading axis and agents have an open response surface; #873: own messages at the end. */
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
    below,
    quote,
    seq,
    highlighted = false,
    link,
    citations = [],
    agentVersion,
    onSources,
    sourcesShown,
    reply,
    attachments = [],
    at,
    continuation = false,
    routineName,
    authorCard,
  } = props;
  const [cardOpen, setCardOpen] = useState(false);
  const agent = actor === "agent";
  const own = actor === "self";
  const postedAt = at ?? reply?.at;
  const [copyState, setCopyState] = useState<"copied" | "failed" | "linkCopied">();
  // #1304: on touch or a narrow screen, "More actions" opens the bar; with a pointer it shows on hover or focus, and
  // Escape hides it until the pointer leaves or the focus comes back to it.
  const [barOpen, setBarOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const articleRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (copyState === undefined) return;
    const shown = setTimeout(() => setCopyState(undefined), COPIED_MS);
    return () => clearTimeout(shown);
  }, [copyState]);
  async function copy(what: "text" | "link") {
    try {
      await navigator.clipboard.writeText(what === "link" ? (link ?? "") : agent ? copyableAgentText(text) : text);
      setCopyState(what === "link" ? "linkCopied" : "copied");
    } catch {
      setCopyState("failed");
    }
  }
  // #873: cards, on the side of the message; a card keeps out of the colored bubble, above its text.
  const files = attachments.length > 0 && (
    <ul aria-label="Attachments" className={cn("flex max-w-full flex-wrap gap-1.5", own && "justify-end")}>
      {/* #873: never a file beside an image: the images first, side by side, then a file a line (`basis-full`). */}
      {[...attachments.filter(isImage), ...attachments.filter((each) => !isImage(each))].map((attachment) => (
        <li
          key={attachment.id}
          className={cn("flex min-w-0 max-w-full", !isImage(attachment) && "basis-full", own && "justify-end")}
        >
          <AttachmentCard attachment={attachment} />
        </li>
      ))}
    </ul>
  );
  function onBarKey(event: KeyboardEvent) {
    // The reaction picker is portaled out of the bar but its keys bubble here: it closes itself on Escape.
    if (event.key !== "Escape" || !(event.target instanceof Node) || !railRef.current?.contains(event.target)) return;
    if (barOpen) {
      setBarOpen(false);
      moreRef.current?.focus();
    } else {
      setDismissed(true);
      articleRef.current?.focus();
    }
  }
  const copied = { copied: "Copied", linkCopied: "Link copied", failed: "Could not copy" } as const;
  const hasActions = text !== "" || link !== undefined || props.addReaction !== undefined;
  // #1304: outside the bubble, on its free side and level with its top; an agent's reply, which spans its column,
  // has it at the end of its author line. On touch or a narrow screen, where the bubble has no width to spare, it opens
  // under the bubble, in the flow, so it covers nothing.
  const place = agent ? "right-0 -top-1" : own ? "right-full mr-1 top-0" : "left-full ml-1 top-0";
  const more = hasActions && (
    <Button
      ref={moreRef}
      variant="ghost"
      size="icon-sm"
      aria-label="More actions"
      aria-expanded={barOpen}
      onClick={() => setBarOpen((shown) => !shown)}
      className={cn(
        "absolute hidden rounded-full text-muted-foreground pointer-coarse:inline-flex max-sm:inline-flex",
        place,
      )}
    >
      <Ellipsis data-icon="inline-start" aria-hidden="true" />
    </Button>
  );
  const rail = hasActions && (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape is handled for the actions inside, which are buttons.
    <div
      ref={railRef}
      data-message-actions=""
      data-open={barOpen ? "true" : undefined}
      onKeyDown={onBarKey}
      onFocus={() => setDismissed(false)}
      className={cn(
        "absolute z-10 flex items-center gap-2 transition-opacity motion-reduce:transition-none pointer-coarse:static pointer-coarse:opacity-100 max-sm:static max-sm:opacity-100",
        place,
        // Escape wins over the words after a copy, which the status has already said.
        dismissed
          ? "opacity-0"
          : copyState !== undefined
            ? "opacity-100"
            : "opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100",
        !barOpen && "pointer-coarse:hidden max-sm:hidden",
        agent && "pointer-coarse:self-start max-sm:self-start",
      )}
    >
      {own && continuation && postedAt && (
        // #873: a grouped message repeats no time on sight; the pointer or the keyboard asks for it, where there is room.
        <span
          data-own-time=""
          aria-hidden="true"
          className="whitespace-nowrap text-xs text-muted-foreground opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 max-sm:hidden"
        >
          {formatTime(new Date(postedAt))}
        </span>
      )}
      <fieldset
        aria-label="Message actions"
        className="relative flex items-center gap-0.5 rounded-full border bg-popover p-0.5 text-popover-foreground shadow-sm"
      >
        {props.addReaction}
        {text !== "" && (
          <MessageAction label="Copy message" tip="Copy" onClick={() => void copy("text")}>
            <Copy data-icon="inline-start" aria-hidden="true" />
          </MessageAction>
        )}
        {link !== undefined && (
          <MessageAction label="Copy link" tip="Copy link" onClick={() => void copy("link")}>
            <Link data-icon="inline-start" aria-hidden="true" />
          </MessageAction>
        )}
        {copyState !== undefined && (
          // In place of the actions for a moment, so a check alone is not read as "mark as done"; the status speaks.
          <span
            aria-hidden="true"
            data-copied={copyState}
            className={cn(
              "pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-popover px-2 text-xs font-medium whitespace-nowrap",
              copyState === "failed" && "text-destructive",
            )}
          >
            {copied[copyState]}
          </span>
        )}
        <span role="status" className="sr-only">
          {copyState === "copied"
            ? "Copied"
            : copyState === "linkCopied"
              ? "Link copied"
              : copyState === "failed"
                ? "Could not copy. Try again."
                : ""}
        </span>
      </fieldset>
    </div>
  );
  return (
    <article
      ref={articleRef}
      // #1304: Escape in the bar brings the focus back here, out of the actions it hides.
      tabIndex={-1}
      onPointerLeave={() => setDismissed(false)}
      id={seq === undefined ? undefined : `message-${seq}`}
      data-side={side}
      data-seq={seq}
      data-actor={actor}
      data-state={state}
      data-continuation={continuation ? "true" : undefined}
      data-mentions-you={state === "mentionsYou" ? "true" : undefined}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "group/message flex gap-3 rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none",
        own && "justify-end",
        // The line clips its paint: the padding keeps the focus ring of the actions whole.
        continuation && "-mt-5 pt-1",
        agent && "mt-2",
        highlighted && "bg-accent",
      )}
    >
      {!own && (
        <div className="w-8 shrink-0">
          {!continuation &&
            (() => {
              const face = (
                <Avatar
                  agentId={props.agentId}
                  kind={agent ? "agent" : "person"}
                  name={authorName}
                  photo={agent ? undefined : props.authorPhoto}
                  className="size-8 text-foreground"
                />
              );
              // #1235: the face opens the card for the pointer; Tab reaches it once, by the name, which gets the focus back.
              return authorCard ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`About ${authorName}`}
                  aria-haspopup="dialog"
                  data-author-face=""
                  onClick={() => setCardOpen((shown) => !shown)}
                  className="rounded-full"
                >
                  {face}
                </button>
              ) : (
                face
              );
            })()}
        </div>
      )}
      <div
        className={cn(
          "relative flex min-w-0 flex-1 flex-col gap-2",
          // The conversation clips at its edge, and an own message ends there: the inset keeps a focus ring whole.
          own && "items-end pr-1",
          // #1304: a person's column is wider than the reading width by the bar, which a long bubble leaves beside it.
          agent ? "max-w-4xl" : "max-w-[calc(var(--container-2xl)+(--spacing(25)))]",
        )}
      >
        <div
          className={cn(
            "flex flex-col gap-0.5",
            continuation && "sr-only",
            // #1304: an agent's author line keeps the bar's width, so a long name wraps before the bar covers it.
            agent && "pr-25 pointer-coarse:pr-0 max-sm:pr-0",
          )}
        >
          {/* #1304: a long name without spaces breaks too, so the bar beside it never covers it. */}
          <p className="flex min-w-0 flex-wrap items-center wrap-anywhere gap-x-2 gap-y-1 text-sm leading-5 font-medium">
            {own ? (
              // #873: no name on sight, as the side already says who wrote it; a screen reader still hears the author.
              <>
                <span className="sr-only">{authorName}</span>
                <span className="sr-only">You</span>
              </>
            ) : authorCard && !continuation ? (
              <AuthorCard subject={authorCard} open={cardOpen} onOpenChange={setCardOpen}>
                {authorName}
              </AuthorCard>
            ) : (
              authorName
            )}
            {agent && <Badge variant="agent">Agent</Badge>}
            {agentVersion !== undefined && (
              <span
                title={`The version of ${authorName} that wrote this reply`}
                className="text-xs font-normal text-muted-foreground"
              >
                v{agentVersion}
              </span>
            )}
            {postedAt && (
              <time dateTime={postedAt} className="text-xs leading-normal font-normal text-muted-foreground">
                {formatTime(new Date(postedAt))}
              </time>
            )}
            {routineName !== undefined && (
              <span data-routine="" className="text-xs leading-normal font-normal text-muted-foreground">
                {`via Routine · ${routineName}`}
              </span>
            )}
          </p>
        </div>
        {quote}
        {reply?.run && <RunSteps {...reply.run} />}
        {text !== "" && files}
        <div
          data-message-body=""
          className={cn(
            "flex min-w-0 flex-col gap-1",
            own ? "items-end" : "items-start",
            // #1304: the bar sits beside a person's bubble, so a long one leaves its width free; on touch or a narrow
            // screen, the "More actions" button's. An agent's reply has the bar on its author line and keeps the whole width.
            agent
              ? "max-w-full"
              : "relative max-w-[calc(100%-(--spacing(25)))] pointer-coarse:max-w-[calc(100%-(--spacing(8)))] max-sm:max-w-[calc(100%-(--spacing(8)))]",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 max-w-full flex-col gap-2 rounded-lg",
              !agent && "relative w-fit",
              !agent && text !== "" && "px-3 py-2",
              !agent && text !== "" && (actor === "self" ? "bg-message-own" : "bg-muted"),
              state === "notSent" && "border border-destructive",
              state === "mentionsYou" && "ring-1 ring-primary",
            )}
          >
            {/* On the bubble, so the bar opening under it leaves the button where it was tapped. */}
            {!agent && more}
            {state === "mentionsYou" && <span className="sr-only">Mentions you</span>}
            {agent ? (
              // #314: an agent's reply reads as Markdown; a line break the model wrote still breaks the line.
              <div
                data-testid="message-text"
                className="flex min-w-0 flex-col gap-2 text-base leading-normal break-words whitespace-pre-line"
              >
                <MessageMarkdown text={text} citations={citations} />
              </div>
            ) : text === "" ? null /* #709: a message of files only has no text to show. */ : (
              <p data-testid="message-text" className="text-base leading-normal break-words whitespace-pre-wrap">
                {withMentions(text, mentionSpans, nameOf)}
              </p>
            )}
            {text === "" && files}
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
          {agent && more}
          {rail}
        </div>
        {props.reactions}
        {below}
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
    </article>
  );
}

function Sending({ writtenAt }: { writtenAt: number }) {
  const slow = useAfter(writtenAt, SLOW_SEND_MS);
  return slow ? <p className="text-xs leading-normal text-muted-foreground">Sending…</p> : null;
}
