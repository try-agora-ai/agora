import type { AttachmentResponse, MeResponse, RoomEvent } from "@agora/contracts";
import { ArrowDown, Hash } from "lucide-react";
import {
  Fragment,
  memo,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useCallPlatforms } from "@/hooks/use-call-platforms.ts";
import { useLiveAgents } from "@/hooks/use-live-room.ts";
import { useMessageLink } from "@/hooks/use-message-link.ts";
import { useMessageReactions } from "@/hooks/use-message-reactions.ts";
import { useQuoteNavigation } from "@/hooks/use-quote-navigation.ts";
import { useReplyRatings } from "@/hooks/use-reply-ratings.ts";
import type { ReplyRun } from "@/hooks/use-reply-runs.ts";
import type { useRoomLog } from "@/hooks/use-room-log.ts";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { callCards } from "@/lib/call-cards.ts";
import { type CitationState, citedSources } from "@/lib/citations.ts";
import { dayBreaks } from "@/lib/day.ts";
import { messageLink } from "@/lib/message-link.ts";
import { reactionsFor, shouldReadReactionHistory } from "@/lib/message-reactions.ts";
import { runStepLines } from "@/lib/run-steps.ts";
import { cn } from "@/lib/utils.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { type AuthorCardSubject, authorCardKey } from "./author-card.tsx";
import { CallCard } from "./call-card.tsx";
import { CreationProposalCard } from "./creation-proposal-card.tsx";
import { DaySeparator } from "./day-separator.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { LoadError } from "./load-error.tsx";
import { MemoryUpdateCard } from "./memory-update-card.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { AddReaction, MessageReactions } from "./message-reactions.tsx";
import { ReadReceipt } from "./read-receipt.tsx";
import { ReplyQuote } from "./reply-quote.tsx";
import { ReplyRating } from "./reply-rating.tsx";
import { RunLabel } from "./run-label.tsx";
import { type StopRetry, SystemLine } from "./system-line.tsx";
import { ToolRequestCard } from "./tool-request-card.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { type RunNotice, STEP_TEXT, type WorkingAgent, WorkingLine } from "./working-line.tsx";

type Run = Extract<RoomEvent, { type: "run.state_changed" }>["payload"];

type Props = {
  messageNavigation?: Ref<(seq: number) => Promise<void>>;
  client: ApiClient;
  /** #626: to the Tool's server, where the person connects their own account. */
  navigate: (url: string) => void;
  viewer: "member" | "reader";
  readOnly?: boolean | undefined;
  onSignedOut: () => void;
  log: ReturnType<typeof useRoomLog>;
  runs: ReadonlyMap<string, Run>;
  onRunAction?: ((run: Run) => void) | undefined;
  /** #285: what the citations of the replies are now, by seq and number. */
  citationStates: ReadonlyMap<number, ReadonlyMap<number, CitationState>>;
  /** #666: the run behind each agent's reply, by seq, and where the reader may open a run, if anywhere. */
  replyRuns: ReadonlyMap<number, ReplyRun>;
  seeRun: (runId: string) => { href: string; open: () => void } | undefined;
  roomId: string;
  user: MeResponse["user"];
  roomName: string;
  /** The people's names, also of who left, by user id. */
  names: ReadonlyMap<string, string>;
  /** ADR-0137: the version of each member's provider photo, by user id; who has none, or left, is not in it. */
  photos?: ReadonlyMap<string, string>;
  /** An agent's name now, or the one its last change of the Room recorded (#19). */
  agentName: (agentId: string) => string;
  /** #1235: the card of a message's author, opened from their name or face; absent, none opens. */
  authorCard?: ((author: { type: "user" | "agent"; id: string }) => AuthorCardSubject | undefined) | undefined;
  /** The runs that stopped or failed whose line the Room shows until dismissed (#20). */
  notices: RunNotice[];
  /** #1158: Try again on the line of a run a person stopped, by run, only for who may. */
  stopRetries?: ReadonlyMap<string, StopRetry>;
  nameOf: (mention: { type: "agent" | "user"; id: string }) => string | undefined;
  /** Who is in a Room without messages, shown at its start (#95). */
  emptyPeople: ReactNode;
  /** What the start of a Room without messages offers: adding people and agents, for an admin. */
  emptyActions: ReactNode;
  /** ADR-0135, #1189: what a direct message without messages shows in place of a Room's start. */
  start?: ReactNode;
  /** #435: "N sources" of a reply, by its seq, which opens them in Room context. */
  onSources?: (seq: number, trigger: HTMLButtonElement) => void;
  /** #1043: a call's card opens the call in Meetings; absent, calls show no card. */
  onOpenCall?: (callId: string, trigger: HTMLElement) => void;
  /** #687: the reply whose sources Room context shows now, and the id of that list; `null` while it shows none. */
  sourcesShown?: { seq: number; controls: string } | null;
  /** Whether the conversation follows new messages; the composer sets it when the person sends. */
  stickToBottom: RefObject<boolean>;
  /** #471: when the person chose the Room, from which the skeleton's second is counted. */
  openedAt?: number | undefined;
  /** #1233: the seq of the message the Room's link opens at, and how far down the person has seen since. */
  openAt?: number | undefined;
  onShownUpTo?: ((seq: number) => void) | undefined;
  /**
   * ADR-0086, #801: a conversation of the personal chat: only its messages, Queued on what waits for the next run
   * (ADR-0097), and `start` in place of a Room's start.
   */
  personal?:
    | {
        start: ReactNode;
        failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
        onOpenItem: (item: { kind: "skill"; id: string }) => void;
      }
    | undefined;
};

// How close to the end the conversation must be to follow new messages.
const AT_END_PX = 48;

/** The id the skip link of Work points to (#179). */
export const CONVERSATION_ID = "conversation";

/**
 * #467: one item of the conversation, drawn again only when its event or what it shows of the rest (`deps`) changed:
 * someone typing, the same people present, a new message or a mention in another Room leave the others as they are.
 */
const ConversationItem = memo(
  function ConversationItem({ draw }: { deps: readonly unknown[]; draw: () => ReactNode }) {
    return draw();
  },
  // An event of the log never changes once it has its seq, which is the item's key: only `deps` can.
  (before, after) =>
    before.deps.length === after.deps.length && before.deps.every((dep, at) => Object.is(dep, after.deps[at])),
);

/**
 * The conversation by seq, below the start of the Room while it has no messages: the history pages, the messages and
 * lines of the log, what this person is still sending, and the agents working (#19), after the last message or pinned
 * above the composer while the conversation is scrolled up.
 */

/** #709: each file of a message with the address that opens it, through the API, for whoever reads the Room. */
function attachmentLinks(roomId: string, attachments: AttachmentResponse[] | undefined) {
  return attachments?.map((attachment) => ({
    ...attachment,
    href: `/api/rooms/${roomId}/attachments/${attachment.id}`,
  }));
}

export function RoomConversation({
  log: roomLog,
  messageNavigation,
  client,
  navigate,
  viewer,
  readOnly = false,
  onSignedOut,
  runs,
  onRunAction,
  citationStates,
  replyRuns,
  seeRun,
  roomId,
  user,
  roomName,
  names,
  photos,
  agentName,
  authorCard,
  notices,
  stopRetries,
  nameOf,
  emptyPeople,
  emptyActions,
  start: ownStart,
  onSources,
  onOpenCall,
  sourcesShown = null,
  stickToBottom,
  openedAt,
  openAt,
  onShownUpTo,
  personal,
}: Props) {
  // #467: the agents working, read here and not by the Room's view, so they draw the conversation without the rest,
  // and a person typing draws none of it; its items only where they show (the labels of runs).
  const log = { ...roomLog, typing: useLiveAgents(roomLog.live) };
  const start = personal?.start ?? ownStart;
  const reactions = useMessageReactions(client, roomId, log.events, onSignedOut);
  const canReact = viewer === "member" && !readOnly;
  const reactionControls = (seq: number) => (
    <MessageReactions
      reactions={reactionsFor(reactions.current, seq)}
      userId={user.id}
      nameOf={(id) => (id.startsWith("agent_") ? agentName(id) : (names.get(id) ?? "Unknown person"))}
      onChange={canReact ? (emoji, eventId) => reactions.change(seq, emoji, eventId) : undefined}
    />
  );
  // #1304: the first reaction comes from the message's action bar.
  const addReaction = (seq: number) =>
    canReact ? (
      <AddReaction
        reactions={reactionsFor(reactions.current, seq)}
        userId={user.id}
        onChange={(emoji, eventId) => reactions.change(seq, emoji, eventId)}
      />
    ) : undefined;
  // Launch pack: a member's private rating of each agent's reply; never in a personal conversation's Metis replies.
  const canRate = viewer === "member" && !readOnly;
  // Read only once a reply is loaded: a Room of people alone never asks.
  const hasReply = log.events.some((event) => event.type === "message.posted" && event.author.type === "agent");
  const ratings = useReplyRatings(client, roomId, canRate && hasReply, onSignedOut);
  const replyControls = (seq: number, agentId: string) => (
    <div className="flex flex-wrap items-start gap-1">
      {reactionControls(seq)}
      {canRate && (
        <ReplyRating
          agentName={agentName(agentId)}
          current={ratings.current.get(seq)}
          onRate={(body) => ratings.rate(seq, body)}
        />
      )}
    </div>
  );
  // #666: a reply's run, once read, with its steps from what the Room holds: the actions it asked for, its sources.
  const runOfReply = (seq: number, cited: Array<{ title: string }>) => {
    const run = replyRuns.get(seq);
    if (!run || run.durationMs === null) return undefined;
    return {
      durationMs: run.durationMs,
      steps: runStepLines(run.runId, log.events, cited, run.steps, run.toolCalls),
      seeRun: run.canSeeRun ? seeRun(run.runId) : undefined,
    };
  };
  const conversation = useRef<HTMLElement>(null);
  // Distance from the bottom while older messages load, so the reading position does not jump when they arrive.
  const keepFromBottom = useRef<number | null>(null);
  const readingAnchor = useRef<{ element: HTMLElement; top: number } | null>(null);
  const quotes = useQuoteNavigation({ log, conversation, stickToBottom });
  useImperativeHandle(messageNavigation, () => quotes.goToRequest);
  const linked = useMessageLink({
    openAt,
    loaded: roomLog.history.kind === "loaded",
    goTo: quotes.goToRequest,
    highlighted: quotes.highlighted,
    travelling: quotes.travelling,
    conversation,
    atEndPx: AT_END_PX,
    onShownUpTo,
  });
  // #1233: a personal conversation has no address for its messages.
  const linkOf = (seq: number) => (personal ? undefined : messageLink(roomId, seq));
  // #469: a height that changes without a render of the conversation ("Sending…" after a second, a font, a citation
  // that resolves) keeps it at the end while the person is there; each child of the log is observed.
  const heights = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // #468: while the older page loads, the lines a jump to the top shows take their height from the guess (index.css);
      // the distance from the end is the one they leave.
      if (keepFromBottom.current !== null) keepFromBottom.current = element.scrollHeight - element.scrollTop;
      else if (stickToBottom.current) element.scrollTop = element.scrollHeight;
    });
    heights.current = observer;
    // The log itself too: it gets shorter as Message grows with a long draft (2026-11-13), with no child resized.
    observer.observe(element);
    return () => {
      observer.disconnect();
      heights.current = null;
    };
  }, [stickToBottom]);

  // #468: only when what the conversation holds changes; a render that changes none of it (Room settings opening, a
  // quote marked) reads no height, which would lay out the whole conversation. Heights changed without a new line are
  // the observer's (#469).
  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    for (const child of element.children) heights.current?.observe(child);
    if (log.loadingOlder) {
      // The loading line lies over the top (#469), so only the older page is compensated (#111).
      keepFromBottom.current ??= element.scrollHeight - element.scrollTop;
      if (readingAnchor.current === null) {
        const top = element.getBoundingClientRect().top;
        for (const message of element.querySelectorAll<HTMLElement>("article[data-seq]")) {
          const bounds = message.getBoundingClientRect();
          if (bounds.height > 0 && bounds.bottom > top && bounds.top < top + element.clientHeight) {
            // #468: inspect a body's layout only once its article is visible; off-screen lines keep their estimates.
            const text = message.querySelector<HTMLElement>('[data-testid="message-text"]');
            if (!text) continue;
            const textBounds = text.getBoundingClientRect();
            if (textBounds.bottom > top && textBounds.top < top + element.clientHeight) {
              readingAnchor.current = { element: text, top: textBounds.top };
              break;
            }
          }
        }
      }
    } else if (keepFromBottom.current !== null) {
      // The older page is on screen: the message being read stays where it was (#111).
      element.scrollTop = element.scrollHeight - keepFromBottom.current;
      // #927: joining the preceding group can remove the first article's header. Preserve the body's position,
      // rather than the article's edge, so the text being read stays in place through that reflow.
      const anchor = readingAnchor.current;
      if (anchor?.element.isConnected) {
        element.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
      }
      readingAnchor.current = null;
      keepFromBottom.current = null;
    } else if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [log.events, log.pending, log.loadingOlder, log.olderFailed, log.history.kind, log.typing, stickToBottom]);

  // #873: a line per run at work, with its Stop, and one for an agent the live signal says works before its run reads.
  // By id, not by name: an archived Atlas still working and the new Atlas are two.
  const typingAgents = log.typing;
  const runsAtWork = [...runs.values()].filter((run) => run.status === "working" || run.status === "awaiting_approval");
  function textOf(author: (typeof typingAgents)[number] | undefined, run: (typeof runsAtWork)[number] | undefined) {
    if (run?.status === "awaiting_approval") {
      // #626: the request the run paused on asks who asked for it to connect their own account.
      const forAccount =
        log.events.findLast(
          (each): each is Extract<RoomEvent, { type: "approval.requested" }> =>
            each.type === "approval.requested" && each.payload.runId === run.runId,
        )?.payload.needsAccount === true;
      return { text: forAccount ? "is waiting for an account" : "is awaiting approval" };
    }
    const step = author?.step;
    if (step?.kind === "waiting_for_run") return { text: `is waiting for @${agentName(step.agentId)}` };
    if (step) return { text: STEP_TEXT[step.kind], startedAt: step.startedAt };
    return { text: author ? "is writing…" : "is working" };
  }
  const agentsAtWork: WorkingAgent[] = [
    ...runsAtWork.map((run) => ({
      key: run.runId,
      agentId: personal ? undefined : run.agentId,
      name: agentName(run.agentId),
      ...textOf(
        typingAgents.find((author) => author.id === run.agentId),
        run,
      ),
      onStop: onRunAction && (() => onRunAction(run)),
    })),
    ...typingAgents
      .filter((author) => !runsAtWork.some((run) => run.agentId === author.id))
      .map((author) => ({
        key: author.id,
        agentId: personal ? undefined : author.id,
        name: agentName(author.id),
        ...textOf(author, undefined),
      })),
  ];
  const [atBottom, setAtBottom] = useState(true);
  // #473: the messages of others that arrived while the person read above, until they reach the end. The person's own
  // messages and the lines of the log do not count; older pages have lower seqs, so they never do.
  const [unseen, setUnseen] = useState(0);
  const lastSeen = useRef<number | null>(null);
  useEffect(() => {
    if (log.history.kind !== "loaded") return;
    const newest = log.events.at(-1)?.seq ?? 0;
    const since = lastSeen.current;
    lastSeen.current = Math.max(since ?? 0, newest);
    if (since === null || stickToBottom.current) return;
    const arrived = log.events.filter(
      (event) =>
        event.seq > since &&
        event.type === "message.posted" &&
        !(event.author.type === "user" && event.author.id === user.id),
    ).length;
    if (arrived > 0) setUnseen((count) => count + arrived);
  }, [log.events, log.history.kind, stickToBottom, user.id]);

  function toEnd() {
    const element = conversation.current;
    if (element) element.scrollTop = element.scrollHeight;
    stickToBottom.current = true;
    setAtBottom(true);
    setUnseen(0);
  }

  function onScroll() {
    const element = conversation.current;
    if (!element) return;
    // #927: scrolling during the request chooses a new reading position; keep it when the page arrives.
    const anchor = readingAnchor.current;
    if (anchor) anchor.top = anchor.element.getBoundingClientRect().top;
    // #468: on the way to a quoted request the scroll starts from the end; that is not the person staying there, which
    // would bring the conversation back to the end under the smooth scroll.
    stickToBottom.current =
      !quotes.travelling() && element.scrollHeight - element.scrollTop - element.clientHeight < AT_END_PX;
    // #873: the line is about to move out of the conversation with the focus of its Stop; on the page the keys would stop
    // scrolling. The conversation keeps it, and Tab still reaches Stop.
    if (!stickToBottom.current && element.querySelector("[data-run] :focus")) element.focus({ preventScroll: true });
    setAtBottom(stickToBottom.current);
    if (stickToBottom.current) setUnseen(0);
    linked.measure();
    // #469: about a screen before the top, so the older page is often there before the person reaches it.
    if (element.scrollTop <= element.clientHeight && log.hasOlder && !log.loadingOlder && !log.olderFailed) {
      void log.loadOlder();
    }
  }

  // P10: a member stopping a run writes a system line. Other run states stay beside their mentions.
  // Approval decisions and results update the request card instead of adding conversation lines.
  // ADR-0122: the agents whose runs read each message while they worked, by the message's seq, each once.
  const readBy = new Map<number, string[]>();
  for (const event of log.events) {
    if (event.type !== "run.messages_read") continue;
    for (const seq of event.payload.messageSeqs) {
      const agents = readBy.get(seq) ?? [];
      if (!agents.includes(event.payload.agentId)) readBy.set(seq, [...agents, event.payload.agentId]);
    }
  }
  const withoutReactions = log.events.filter(
    (event): event is Exclude<RoomEvent, { type: "reaction.changed" }> => event.type !== "reaction.changed",
  );
  const listed = withoutReactions.filter(
    (event) =>
      (event.type !== "run.state_changed" ||
        (event.payload.status === "cancelled" &&
          (event.payload.reason === "stopped" || event.payload.reason === "removed_from_queue"))) &&
      event.type !== "run.dismissed" &&
      // ADR-0122: shown under the messages it read, not as a line.
      event.type !== "run.messages_read" &&
      event.type !== "approval.approved" &&
      event.type !== "approval.declined" &&
      event.type !== "approval.expired" &&
      event.type !== "action.finished" &&
      event.type !== "approval.cancelled" &&
      // #932: proposals belong only to personal conversations; their decisions stay in the card.
      !(event.type === "creation.proposed" && !personal) &&
      event.type !== "creation.completed" &&
      event.type !== "creation.declined" &&
      // #1405: a request's decision shows on its card.
      event.type !== "tool_request.accepted" &&
      event.type !== "tool_request.declined" &&
      // #988: a replacement reads once, on the line of its confirmation.
      event.type !== "memory.superseded" &&
      !(event.type === "memory.conflicted" && event.author.type === "system") &&
      // Founder's decision of 2026-11-04: leaving the workspace and coming back stay in the log, not in the conversation.
      !(personal && event.type.startsWith("member.")) &&
      // #758: the retirement of an admin's old link is not told (the founder's decision of 2026-10-31); out here, so it
      // leaves neither a line nor a day of its own.
      !(event.type === "collection.removed" && event.payload.reason === "knowledge_moved_to_agents"),
  );
  // #1043: a call reads as one card where it started; its lines are read in Meetings.
  const cards = callCards(listed);
  const platformOf = useCallPlatforms(client, roomId, listed);
  const shown = listed.filter((event) => event.type !== "call.utterance" || cards.has(event.seq));
  const needsReactionHistory = shouldReadReactionHistory(log);
  // #905: hidden reaction pages cannot produce scroll events; continue until a message or the log's start.
  useEffect(() => {
    if (needsReactionHistory) void log.loadOlder();
  }, [needsReactionHistory, log.loadOlder]);
  // #221: the lines of the log (who was added, a rename) keep the start; the first message, even one still on its way,
  // takes it away. Limit: the API does not say whether a Room has messages, so while older pages are still to load
  // (over 50 lines of the log) there may be one above and the start stays hidden until they are loaded.
  const atStart =
    log.history.kind === "loaded" &&
    !log.hasOlder &&
    log.pending.length === 0 &&
    !log.events.some((event) => event.type === "message.posted" || event.type === "approval.requested");
  const days = dayBreaks(
    [
      ...shown.map((event) => ({ key: `event-${event.seq}`, at: new Date(event.createdAt) })),
      ...log.pending.map((message) => ({ key: `pending-${message.eventId}`, at: new Date(message.writtenAt) })),
    ],
    new Date(),
  );
  const dayAbove = (key: string) => {
    const label = days.get(key);
    return label === undefined ? null : <DaySeparator label={label} />;
  };

  // #1119: the line of a run that stopped or failed stays right after the message that asked for it, so a later run
  // that fails never takes it along; one whose message is not loaded (an older page) shows at the end, as before.
  const shownSeqs = new Set(shown.map((event) => event.seq));
  const noticesAfter = new Map<number, RunNotice[]>();
  for (const notice of notices) {
    if (shownSeqs.has(notice.triggerSeq))
      noticesAfter.set(notice.triggerSeq, [...(noticesAfter.get(notice.triggerSeq) ?? []), notice]);
  }
  const unanchored = notices.filter((notice) => !shownSeqs.has(notice.triggerSeq));

  // ADR-0116: a "Memory updated" card never splits a person's message group.
  const grouped = shown.filter((event) => event.type !== "memory.admitted");
  const before = new Map(grouped.map((event, index) => [event.seq, grouped[index - 1]]));
  // #851: called only for people. Entity ids distinguish people from agents, even with the same name.
  function continuesPerson(event: Extract<RoomEvent, { type: "message.posted" }>) {
    const previous = before.get(event.seq);
    return (
      previous?.type === "message.posted" &&
      event.author.id === previous.author.id &&
      !days.has(`event-${event.seq}`) &&
      new Date(event.createdAt).getTime() - new Date(previous.createdAt).getTime() <= 120_000
    );
  }

  // ADR-0097: with a run going, what came after the last message any run answers waits for the next run. Only the last of
  // those says so: one run reads them all. Derived from the log, as the ADR decides.
  const lastAnswered = Math.max(0, ...[...runs.values()].map((run) => run.triggerSeq));
  const lastWaiting =
    personal && [...runs.values()].some((run) => ["queued", "working", "awaiting_approval"].includes(run.status))
      ? log.events.findLast(
          (event) => event.type === "message.posted" && event.author.type === "user" && event.seq > lastAnswered,
        )?.seq
      : undefined;

  // #1405: a new decision on a request for a Tool reads the cards again.
  const toolDecisions = log.events.filter(
    (event) => event.type === "tool_request.accepted" || event.type === "tool_request.declined",
  ).length;

  /** #467: what an item shows besides its event; the item is drawn again when one of them changes. */
  function depsOf(event: (typeof shown)[number]): unknown[] {
    switch (event.type) {
      case "creation.proposed":
      case "approval.requested":
        return [log.events, viewer, agentName(event.author.id), ...names.values()];
      case "message.posted": {
        const going = [...runs.values()].filter((run) => run.triggerSeq === event.seq);
        return event.author.type === "agent"
          ? [
              JSON.stringify(reactions.current.get(event.seq)),
              JSON.stringify(ratings.current.get(event.seq)),
              viewer,
              readOnly,
              agentName(event.author.id),
              citationStates.get(event.seq),
              quotes.highlighted,
              sourcesShown?.seq,
              replyRuns.get(event.seq),
              event.payload.replyToSeq && quotes.requestAt(event.payload.replyToSeq),
              log.newerCounts.get(event.seq),
              authorCardKey(authorCard?.(event.author)),
              ...names.values(),
            ]
          : [
              JSON.stringify(reactions.current.get(event.seq)),
              viewer,
              readOnly,
              quotes.highlighted,
              continuesPerson(event),
              Boolean(onRunAction),
              event.payload.mentions?.map(nameOf).join(),
              ...going,
              // Stryker disable next-line EqualityOperator: this boolean is only a memo key; negating it preserves exactly when it changes.
              lastWaiting === event.seq,
              photos?.get(event.author.id),
              authorCardKey(authorCard?.(event.author)),
              ...names.values(),
            ];
      }
      case "run.state_changed": {
        const retry = stopRetries?.get(event.payload.runId);
        return [Boolean(retry), retry?.failed, agentName(event.payload.agentId), ...names.values()];
      }
      case "call.started":
      case "call.utterance": {
        const card = cards.get(event.seq);
        return [card?.lines, card?.live, card && platformOf(card.callId), Boolean(onOpenCall), ...names.values()];
      }
      case "call.ended":
        return [platformOf(event.payload.callId), ...names.values()];
      case "tool_request.created":
        return [toolDecisions];
      default:
        return [...names.values()];
    }
  }

  const proposalCard = personal
    ? (event: Extract<RoomEvent, { type: "creation.proposed" }>) => (
        <CreationProposalCard
          proposal={event}
          events={log.events}
          conversationId={roomId}
          client={client}
          failureText={personal.failureText}
          onSignedOut={onSignedOut}
          onOpenItem={personal.onOpenItem}
          refresh={log.refresh}
        />
      )
    : () => undefined;

  function itemOf(event: (typeof shown)[number]) {
    if (event.type === "creation.proposed") return proposalCard(event);
    if (event.type === "tool_request.created")
      return (
        <ToolRequestCard
          toolRequestId={event.payload.toolRequestId}
          roomId={roomId}
          decisions={toolDecisions}
          client={client}
          onSignedOut={onSignedOut}
        />
      );
    if (event.type === "approval.requested")
      return (
        <ApprovalCard
          request={event}
          refresh={log.refresh}
          onSignedOut={onSignedOut}
          events={log.events}
          names={names}
          roomId={roomId}
          client={client}
          agentName={agentName(event.author.id)}
          requesterName={names.get(event.payload.requestedBy) ?? "Unknown person"}
          viewer={viewer}
          userId={user.id}
          navigate={navigate}
        />
      );
    if (event.type === "message.posted" && event.author.type === "agent") {
      const { replyToSeq } = event.payload;
      const request = replyToSeq === undefined ? undefined : quotes.requestAt(replyToSeq);
      return (
        <MessageBubble
          seq={event.seq}
          reactions={replyControls(event.seq, event.author.id)}
          addReaction={addReaction(event.seq)}
          side="start"
          actor="agent"
          agentId={personal ? undefined : event.author.id}
          state="default"
          authorName={agentName(event.author.id)}
          authorCard={personal ? undefined : authorCard?.(event.author)}
          text={event.payload.text}
          citations={citedSources(
            roomId,
            event.seq,
            event.payload.citations ?? [],
            citationStates.get(event.seq),
            (seq) => {
              void quotes.goToRequest(seq);
            },
          )}
          highlighted={quotes.highlighted === event.seq}
          link={linkOf(event.seq)}
          agentVersion={event.payload.agentVersion}
          onSources={onSources && ((trigger) => onSources(event.seq, trigger))}
          sourcesShown={
            sourcesShown === null
              ? undefined
              : { expanded: sourcesShown.seq === event.seq, controls: sourcesShown.controls }
          }
          reply={{ at: event.createdAt, run: runOfReply(event.seq, event.payload.citations ?? []) }}
          quote={
            replyToSeq !== undefined &&
            request?.type === "message.posted" && (
              <ReplyQuote
                authorName={
                  request.author.type === "agent"
                    ? agentName(request.author.id)
                    : (names.get(request.author.id) ?? "Unknown person")
                }
                text={request.payload.text}
                newerMessages={log.newerCounts.get(event.seq)}
                onClick={() => void quotes.goToRequest(replyToSeq)}
              />
            )
          }
        />
      );
    }
    if (event.type === "message.posted") {
      const own = event.author.id === user.id;
      const readers = readBy.get(event.seq) ?? [];
      const queuedOn = [...runs.values()].filter((run) => run.triggerSeq === event.seq && run.status === "queued");
      // #873: with one agent asked, the message already says whose run waits.
      const agentsAsked = Math.max(
        queuedOn.length,
        event.payload.mentions?.filter((each) => each.type === "agent").length ?? 0,
      );
      const mentionsYou =
        !own && (event.payload.mentions ?? []).some((mention) => mention.type === "user" && mention.id === user.id);
      return (
        <MessageBubble
          seq={event.seq}
          reactions={reactionControls(event.seq)}
          addReaction={addReaction(event.seq)}
          at={event.createdAt}
          // ADR-0123: a Routine's request always shows its author line, where its mark is.
          continuation={event.payload.routine === undefined && continuesPerson(event)}
          routineName={event.payload.routine?.name}
          highlighted={quotes.highlighted === event.seq}
          link={linkOf(event.seq)}
          {...(own
            ? { side: "end", actor: "self", state: "default" }
            : { side: "start", actor: "person", state: mentionsYou ? "mentionsYou" : "default" })}
          authorName={names.get(event.author.id) ?? "Unknown person"}
          authorPhoto={{ userId: event.author.id, version: photos?.get(event.author.id) ?? null }}
          authorCard={own ? undefined : authorCard?.(event.author)}
          text={event.payload.text}
          mentionSpans={event.payload.mentionSpans}
          attachments={attachmentLinks(roomId, event.payload.attachments)}
          nameOf={nameOf}
          below={
            <>
              {queuedOn.map((run) => (
                <RunLabel
                  key={run.runId}
                  agentName={agentsAsked > 1 ? agentName(run.agentId) : undefined}
                  since={new Date(event.createdAt).getTime()}
                  onRemove={onRunAction && (() => onRunAction(run))}
                />
              ))}
              {lastWaiting === event.seq && <RunLabel since={new Date(event.createdAt).getTime()} />}
              <ReadReceipt agents={readers.map(agentName)} />
            </>
          }
        />
      );
    }
    if (event.type === "run.state_changed") {
      return (
        <SystemLine
          event={event}
          authorName={"stoppedBy" in event.payload ? (names.get(event.payload.stoppedBy) ?? "Someone") : "Someone"}
          agentName={agentName(event.payload.agentId)}
          nameOfAgent={agentName}
          retry={stopRetries?.get(event.payload.runId)}
        />
      );
    }
    if (event.type === "memory.admitted")
      return (
        <MemoryUpdateCard
          client={client}
          roomId={roomId}
          memoryId={event.payload.memoryId}
          canChange={viewer === "member" && !readOnly}
          nameOf={(userId) => names.get(userId) ?? "Someone"}
          onSignedOut={onSignedOut}
        />
      );
    if (event.type === "run.dismissed" || event.type === "run.messages_read" || event.type === "action.finished")
      return null;
    const card = cards.get(event.seq);
    const callCard = card && onOpenCall && (
      <CallCard card={{ ...card, platform: platformOf(card.callId) }} onOpen={onOpenCall} />
    );
    if (event.type === "call.utterance") return callCard ?? null;
    if (
      event.type === "approval.approved" ||
      event.type === "approval.declined" ||
      event.type === "approval.expired" ||
      event.type === "approval.cancelled" ||
      event.type === "tool_request.accepted" ||
      event.type === "tool_request.declined"
    )
      return null;
    // #304: the system writes a suspension the reconciliation found; no line names it.
    const authorName = event.author.type === "system" ? "Someone" : (names.get(event.author.id) ?? "Someone");
    const line = (
      <SystemLine
        event={event}
        authorName={authorName}
        nameOfAgent={agentName}
        callPlatform={event.type === "call.ended" ? platformOf(event.payload.callId) : null}
      />
    );
    return callCard ? (
      <div className="flex flex-col gap-2">
        {line}
        {callCard}
      </div>
    ) : (
      line
    );
  }

  return (
    <>
      <section
        ref={conversation}
        id={CONVERSATION_ID}
        // Focusable only by the skip link (#179), never by Tab; the focus has no ring: the whole log would be framed.
        tabIndex={-1}
        role="log"
        aria-label="Conversation"
        onScroll={onScroll}
        onScrollEnd={() => {
          quotes.arrived();
          linked.measure();
        }}
        // #468: each line off screen costs no layout nor paint (index.css).
        data-conversation=""
        data-no-scrollbar=""
        className="flex min-h-0 flex-1 flex-col justify-end-safe gap-5 overflow-y-auto outline-none"
      >
        {reactions.failed && <LoadError message="Could not load reactions." onRetry={reactions.retry} />}
        {/* #469: the loading line lies over the top and takes no room, so it does not push what is read; always there,
            with the gap it would add taken back, so it never moves the rest when it shows. */}
        <div data-overlay="" className="sticky top-0 z-10 -mb-5 h-0 shrink-0">
          {log.loadingOlder && <HistoryLoader kind="earlier" />}
        </div>
        {log.history.kind === "loading" && <HistoryLoader kind="opening" since={openedAt} />}
        {log.history.kind === "failed" && <LoadError message={log.history.message} onRetry={log.retryHistory} />}
        {atStart && start && <div className="flex flex-1 items-center justify-center">{start}</div>}
        {atStart && !start && (
          <div className="flex flex-1 items-center justify-center">
            <WorkEmptyState
              icon={Hash}
              title={`This is the start of ${roomName}`}
              description="Add people and agents to work together here. Everyone in the Room sees the whole conversation."
              people={emptyPeople}
            >
              {emptyActions}
            </WorkEmptyState>
          </div>
        )}
        {!atStart && <div aria-hidden="true" data-not-a-line="" className="min-h-0 flex-1" />}
        {log.olderFailed && !log.loadingOlder && (
          <HistoryLoader kind="earlier-failed" onRetry={() => void log.loadOlder()} />
        )}
        {/* A run's state (#18) has no line of its own in the conversation: while it works, the Room shows the
            working line, and then its reply (#19); stopped or failed, a line says so after the message that asked for it
            until dismissed (#20, #1119). */}
        {shown.map((event) => (
          <Fragment key={`event-${event.seq}`}>
            {dayAbove(`event-${event.seq}`)}
            <ConversationItem deps={depsOf(event)} draw={() => itemOf(event)} />
            {noticesAfter.has(event.seq) && (
              // Pulled up against its message, as the working slot is against the last one.
              <div className="-mt-2 flex shrink-0 flex-col gap-1">
                <WorkingLine agents={[]} notices={noticesAfter.get(event.seq)} placement="inline" />
              </div>
            )}
          </Fragment>
        ))}
        {log.pending.map((message) => (
          <Fragment key={`pending-${message.eventId}`}>
            {dayAbove(`pending-${message.eventId}`)}
            <MessageBubble
              side="end"
              actor="self"
              {...(message.status === "sent"
                ? { state: "default" }
                : message.status === "sending"
                  ? { state: "sending", writtenAt: message.writtenAt }
                  : { state: "notSent", onRetry: () => log.retry(message.eventId) })}
              authorName={user.name}
              at={new Date(message.writtenAt).toISOString()}
              text={message.text}
              mentionSpans={message.mentions?.mentionSpans}
              attachments={attachmentLinks(roomId, message.mentions?.attachments)}
              nameOf={nameOf}
            />
          </Fragment>
        ))}
        {/* #873: its place is held, so the first line of an agent starting moves no message up; only a second agent's
            does. Pulled up against the last message, so the end of the conversation keeps little empty. */}
        <div data-working-slot="" className={cn("-mt-2 flex shrink-0 flex-col gap-1", !atStart && "min-h-8")}>
          {atBottom && <WorkingLine agents={agentsAtWork} notices={unanchored} placement="inline" />}
        </div>
      </section>
      {/* #473 (#472, ADR-0079): floating over the end of the conversation, above the pinned working line, so it covers
          neither it nor the composer; always there, with the column's gap taken back, and announced politely. */}
      <div role="status" aria-label="New messages" className="relative -mt-5 h-0">
        {unseen > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={toEnd}
            className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full shadow-sm motion-safe:animate-in motion-safe:fade-in-0"
          >
            <ArrowDown aria-hidden />
            {unseen === 1 ? "1 new message" : `${unseen} new messages`}
          </Button>
        )}
      </div>
      {!atBottom && <WorkingLine agents={agentsAtWork} notices={unanchored} placement="pinned" />}
    </>
  );
}
