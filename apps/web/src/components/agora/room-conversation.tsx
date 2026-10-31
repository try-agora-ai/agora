import type { MeResponse, RoomEvent } from "@agora/contracts";
import { ArrowDown, Hash } from "lucide-react";
import {
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useLiveTyping } from "@/hooks/use-live-room.ts";
import { useQuoteNavigation } from "@/hooks/use-quote-navigation.ts";
import type { ReplyRun } from "@/hooks/use-reply-runs.ts";
import type { useRoomLog } from "@/hooks/use-room-log.ts";
import type { ApiClient } from "@/lib/api.ts";
import { type CitationState, citedSources } from "@/lib/citations.ts";
import { dayBreaks } from "@/lib/day.ts";
import type { LiveRoom } from "@/lib/live-room.ts";
import { runStepLines } from "@/lib/run-steps.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { DaySeparator } from "./day-separator.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { LoadError } from "./load-error.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { ReplyQuote } from "./reply-quote.tsx";
import { RunLabel } from "./run-label.tsx";
import { SystemLine } from "./system-line.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";
import { type RunNotice, WorkingLine } from "./working-line.tsx";

type Props = {
  client: ApiClient;
  /** #626: to the Tool's server, where the person connects their own account. */
  navigate: (url: string) => void;
  viewer: "member" | "reader";
  onSignedOut: () => void;
  log: ReturnType<typeof useRoomLog>;
  runs: ReadonlyMap<string, Extract<RoomEvent, { type: "run.state_changed" }>["payload"]>;
  onRunAction?: ((run: Extract<RoomEvent, { type: "run.state_changed" }>["payload"]) => void) | undefined;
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
  /** An agent's name now, or the one its last change of the Room recorded (#19). */
  agentName: (agentId: string) => string;
  /** The runs that stopped or failed whose line the Room shows until dismissed (#20). */
  notices: RunNotice[];
  nameOf: (mention: { type: "agent" | "user"; id: string }) => string | undefined;
  /** Who is in a Room without messages, shown at its start (#95). */
  emptyPeople: ReactNode;
  /** What the start of a Room without messages offers: adding people and agents, for an admin. */
  emptyActions: ReactNode;
  /** #435: "N sources" of a reply, by its seq, which opens them in Room context. */
  onSources?: (seq: number) => void;
  /** #687: the reply whose sources Room context shows now, and the id of that list; `null` while it shows none. */
  sourcesShown?: { seq: number; controls: string } | null;
  /** Whether the conversation follows new messages; the composer sets it when the person sends. */
  stickToBottom: RefObject<boolean>;
  /** #471: when the person chose the Room, from which the skeleton's second is counted. */
  openedAt?: number | undefined;
};

// How close to the end the conversation must be to follow new messages.
const AT_END_PX = 48;

/** The id the skip link of Work points to (#179). */
export const CONVERSATION_ID = "conversation";

type Run = Extract<RoomEvent, { type: "run.state_changed" }>["payload"];

/**
 * #467: one item of the conversation, drawn again only when its event or what it shows of the rest (`deps`) changed:
 * someone typing, the same people present, a new message or a mention in another Room leave the others as they are.
 * What an item does on a click is read when it happens, so an item not drawn again never acts on an old Room.
 */
const ConversationItem = memo(
  function ConversationItem({ draw }: { event: unknown; deps: readonly unknown[]; draw: () => ReactNode }) {
    return draw();
  },
  (before, after) =>
    before.event === after.event &&
    before.deps.length === after.deps.length &&
    before.deps.every((dep, at) => Object.is(dep, after.deps[at])),
);

/** #467: the working line, the only part of the conversation that shows who is typing. */
function LiveWorkingLine({
  live,
  agentName,
  runs,
  notices,
  placement,
}: {
  live: LiveRoom;
  agentName: (agentId: string) => string;
  runs: ReadonlyMap<string, Run>;
  notices: RunNotice[];
  placement: "inline" | "pinned";
}) {
  const typing = useLiveTyping(live);
  // Counted by agent, not by name: an archived Atlas still working and the new Atlas are two.
  const writingAgents = [...new Set(typing.filter((author) => author.type === "agent").map((author) => author.id))].map(
    agentName,
  );
  const [step] = typing.flatMap((author) =>
    author.type === "agent" && author.step?.kind === "searching_library"
      ? [{ kind: author.step.kind, startedAt: author.step.startedAt }]
      : [],
  );
  const waiting = typing.flatMap((author) =>
    author.type === "agent" && author.step?.kind === "waiting_for_run" && author.step.agentId
      ? [{ agent: agentName(author.id), target: agentName(author.step.agentId) }]
      : [],
  );
  const queued = [...runs.values()].filter((run) => run.status === "queued").length;
  return (
    <WorkingLine
      names={writingAgents}
      step={step}
      waiting={waiting}
      queued={queued}
      notices={notices}
      placement={placement}
    />
  );
}

/** #467: the label of a run beside its mention, which says who the agent waits for while it waits (#385). */
function LiveRunLabel({
  live,
  run,
  forAccount,
  agentName,
  onAction,
}: {
  live: LiveRoom;
  run: Run & { status: "queued" | "working" | "awaiting_approval" };
  forAccount: boolean;
  agentName: (agentId: string) => string;
  onAction: (() => void) | undefined;
}) {
  const author = useLiveTyping(live).find((each) => each.type === "agent" && each.id === run.agentId);
  const target =
    run.status === "working" && author?.type === "agent" && author.step?.kind === "waiting_for_run"
      ? author.step.agentId
      : undefined;
  return (
    <RunLabel
      onAction={onAction}
      state={target ? "waiting" : run.status}
      forAccount={forAccount}
      waitingFor={target ? agentName(target) : undefined}
    />
  );
}

const isOpenRun = (run: Run): run is Run & { status: "queued" | "working" | "awaiting_approval" } =>
  run.status === "queued" || run.status === "working" || run.status === "awaiting_approval";

/**
 * The conversation by seq, below the start of the Room while it has no messages: the history pages, the messages and
 * lines of the log, what this person is still sending, and the agents working (#19), after the last message or pinned
 * above the composer while the conversation is scrolled up.
 */
export function RoomConversation({
  log,
  client,
  navigate,
  viewer,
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
  agentName,
  notices,
  nameOf,
  emptyPeople,
  emptyActions,
  onSources,
  sourcesShown = null,
  stickToBottom,
  openedAt,
}: Props) {
  // #666: a reply's run, once read, with its steps from what the Room holds: the actions it asked for, its sources.
  // The link to a run, opened through what the latest render was given.
  const runLink = (runId: string) => {
    const link = seeRun(runId);
    return link && { href: link.href, open: () => latest.current.seeRun(runId)?.open() };
  };
  const runOfReply = (seq: number, cited: Array<{ title: string }>) => {
    const run = replyRuns.get(seq);
    if (!run || run.durationMs === null) return undefined;
    return {
      durationMs: run.durationMs,
      steps: runStepLines(run.runId, log.events, cited, run.steps, run.toolCalls),
      seeRun: run.canSeeRun ? runLink(run.runId) : undefined,
    };
  };
  const conversation = useRef<HTMLElement>(null);
  // Distance from the bottom while older messages load, so the reading position does not jump when they arrive.
  const keepFromBottom = useRef<number | null>(null);
  const quotes = useQuoteNavigation({ log, conversation, stickToBottom });
  // #469: a height that changes without a render of the conversation ("Sending…" after a second, a font, a citation
  // that resolves) keeps it at the end while the person is there; each child of the log is observed.
  const heights = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (keepFromBottom.current === null && stickToBottom.current) element.scrollTop = element.scrollHeight;
    });
    heights.current = observer;
    return () => {
      observer.disconnect();
      heights.current = null;
    };
  }, [stickToBottom]);

  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    for (const child of element.children) heights.current?.observe(child);
    if (log.loadingOlder) {
      // The loading line lies over the top (#469), so only the older page is compensated (#111).
      keepFromBottom.current ??= element.scrollHeight - element.scrollTop;
    } else if (keepFromBottom.current !== null) {
      // The older page is on screen: the message being read stays where it was (#111).
      element.scrollTop = element.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  });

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
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < AT_END_PX;
    setAtBottom(stickToBottom.current);
    if (stickToBottom.current) setUnseen(0);
    // #469: about a screen before the top, so the older page is often there before the person reaches it.
    if (element.scrollTop <= element.clientHeight && log.hasOlder && !log.loadingOlder && !log.olderFailed) {
      void log.loadOlder();
    }
  }

  // P10: a member stopping a run writes a system line. Other run states stay beside their mentions.
  // Approval decisions and results update the request card instead of adding conversation lines.
  const shown = useMemo(
    () =>
      log.events.filter(
        (event) =>
          (event.type !== "run.state_changed" ||
            (event.payload.status === "cancelled" &&
              (event.payload.reason === "stopped" || event.payload.reason === "removed_from_queue"))) &&
          event.type !== "run.dismissed" &&
          event.type !== "approval.approved" &&
          event.type !== "approval.declined" &&
          event.type !== "approval.expired" &&
          event.type !== "action.finished" &&
          event.type !== "approval.cancelled",
      ),
    [log.events],
  );
  // #221: the lines of the log (who was added, a rename) keep the start; the first message, even one still on its way,
  // takes it away. Limit: the API does not say whether a Room has messages, so while older pages are still to load
  // (over 50 lines of the log) there may be one above and the start stays hidden until they are loaded.
  const atStart =
    log.history.kind === "loaded" &&
    !log.hasOlder &&
    log.pending.length === 0 &&
    !log.events.some((event) => event.type === "message.posted" || event.type === "approval.requested");
  const days = useMemo(
    () =>
      dayBreaks(
        [
          ...shown.map((event) => ({ key: `event-${event.seq}`, at: new Date(event.createdAt) })),
          ...log.pending.map((message) => ({ key: `pending-${message.eventId}`, at: new Date(message.writtenAt) })),
        ],
        new Date(),
      ),
    [shown, log.pending],
  );
  // #467: what each item shows of the rest of the log, worked out once per change of it: the open runs of each
  // mention, and the last event of each run and of each request for approval.
  const runsOfMessage = useMemo(() => {
    const bySeq = new Map<number, Run[]>();
    for (const run of runs.values()) bySeq.set(run.triggerSeq, [...(bySeq.get(run.triggerSeq) ?? []), run]);
    return bySeq;
  }, [runs]);
  const lastOf = useMemo(() => {
    const last = new Map<string, number>();
    for (const event of log.events) {
      const payload: object = event.payload;
      if ("runId" in payload && typeof payload.runId === "string") last.set(payload.runId, event.seq);
      if ("approvalId" in payload && typeof payload.approvalId === "string") last.set(payload.approvalId, event.seq);
    }
    return last;
  }, [log.events]);
  // What an item does is read when it happens, from what this render was given.
  const latest = useRef({ onSources, onRunAction, seeRun, quotes, log, onSignedOut, navigate });
  latest.current = { onSources, onRunAction, seeRun, quotes, log, onSignedOut, navigate };
  const act = useMemo(
    () => ({
      refresh: () => latest.current.log.refresh(),
      onSignedOut: () => latest.current.onSignedOut(),
      navigate: (url: string) => latest.current.navigate(url),
    }),
    [],
  );
  const dayAbove = (key: string) => {
    const label = days.get(key);
    return label === undefined ? null : <DaySeparator label={label} />;
  };

  // The names of a message's mentions as they show now, so a rename draws the message again.
  const mentionNames = (mentions: ReadonlyArray<{ type: "agent" | "user"; id: string }> | undefined) =>
    (mentions ?? []).map((mention) => nameOf(mention) ?? "").join("\n");
  const namesKey = [...names].join("\n");

  /** #467: what an item shows besides its event; the item is drawn again when one of them changes. */
  function depsOf(event: (typeof shown)[number]): unknown[] {
    if (event.type === "approval.requested")
      return [
        lastOf.get(event.payload.approvalId),
        lastOf.get(event.payload.runId),
        agentName(event.author.id),
        namesKey,
        viewer,
        user.id,
      ];
    if (event.type === "message.posted" && event.author.type === "agent") {
      const { replyToSeq } = event.payload;
      const request = replyToSeq === undefined ? undefined : quotes.requestAt(replyToSeq);
      const run = replyRuns.get(event.seq);
      return [
        agentName(event.author.id),
        citationStates.get(event.seq),
        onSources === undefined,
        sourcesShown?.seq === event.seq,
        sourcesShown?.controls,
        run,
        run && lastOf.get(run.runId),
        run?.canSeeRun && seeRun(run.runId)?.href,
        request,
        request?.type === "message.posted" &&
          (request.author.type === "agent" ? agentName(request.author.id) : names.get(request.author.id)),
        log.newerCounts.get(event.seq),
      ];
    }
    if (event.type === "message.posted") {
      const open = (runsOfMessage.get(event.seq) ?? []).filter(isOpenRun);
      return [
        names.get(event.author.id),
        user.id,
        quotes.highlighted === event.seq,
        mentionNames(event.payload.mentions),
        onRunAction === undefined,
        ...open,
        ...open.map((run) => lastOf.get(run.runId)),
      ];
    }
    if (event.type === "run.state_changed")
      return [
        "stoppedBy" in event.payload ? names.get(event.payload.stoppedBy) : undefined,
        agentName(event.payload.agentId),
      ];
    return ["id" in event.author ? names.get(event.author.id) : undefined];
  }

  function itemOf(event: (typeof shown)[number]) {
    if (event.type === "approval.requested")
      return (
        <ApprovalCard
          request={event}
          refresh={act.refresh}
          onSignedOut={act.onSignedOut}
          events={log.events}
          names={names}
          roomId={roomId}
          client={client}
          agentName={agentName(event.author.id)}
          requesterName={names.get(event.payload.requestedBy) ?? "Unknown person"}
          viewer={viewer}
          userId={user.id}
          navigate={act.navigate}
        />
      );
    if (event.type === "message.posted" && event.author.type === "agent") {
      const { replyToSeq } = event.payload;
      const request = replyToSeq === undefined ? undefined : quotes.requestAt(replyToSeq);
      return (
        <MessageBubble
          seq={event.seq}
          side="start"
          actor="agent"
          state="default"
          authorName={agentName(event.author.id)}
          text={event.payload.text}
          citations={citedSources(roomId, event.seq, event.payload.citations ?? [], citationStates.get(event.seq))}
          agentVersion={event.payload.agentVersion}
          onSources={onSources && (() => latest.current.onSources?.(event.seq))}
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
                onClick={() => void latest.current.quotes.goToRequest(replyToSeq)}
              />
            )
          }
        />
      );
    }
    if (event.type === "message.posted") {
      const own = event.author.id === user.id;
      const mentionsYou =
        !own && (event.payload.mentions ?? []).some((mention) => mention.type === "user" && mention.id === user.id);
      return (
        <MessageBubble
          seq={event.seq}
          highlighted={quotes.highlighted === event.seq}
          {...(own
            ? { side: "end", actor: "self", state: "default" }
            : { side: "start", actor: "person", state: mentionsYou ? "mentionsYou" : "default" })}
          authorName={names.get(event.author.id) ?? "Unknown person"}
          text={event.payload.text}
          mentionSpans={event.payload.mentionSpans}
          nameOf={nameOf}
          runLabel={(agentId) => {
            const run = (runsOfMessage.get(event.seq) ?? []).find(
              (each) => each.agentId === agentId && isOpenRun(each),
            );
            if (!run || !isOpenRun(run)) return null;
            // #626: the request the run paused on asks who asked for it to connect their own account.
            const forAccount =
              log.events.findLast(
                (each): each is Extract<RoomEvent, { type: "approval.requested" }> =>
                  each.type === "approval.requested" && each.payload.runId === run.runId,
              )?.payload.needsAccount === true;
            return (
              <LiveRunLabel
                live={log.live}
                run={run}
                forAccount={forAccount}
                agentName={agentName}
                onAction={onRunAction ? () => latest.current.onRunAction?.(run) : undefined}
              />
            );
          }}
        />
      );
    }
    if (event.type === "run.state_changed") {
      return (
        <SystemLine
          event={event}
          authorName={"stoppedBy" in event.payload ? (names.get(event.payload.stoppedBy) ?? "Someone") : "Someone"}
          agentName={agentName(event.payload.agentId)}
        />
      );
    }
    if (event.type === "run.dismissed" || event.type === "action.finished") return null;
    if (
      event.type === "approval.approved" ||
      event.type === "approval.declined" ||
      event.type === "approval.expired" ||
      event.type === "approval.cancelled"
    )
      return null;
    // #304: the system writes a suspension the reconciliation found; no line names it.
    const authorName = event.author.type === "system" ? "Someone" : (names.get(event.author.id) ?? "Someone");
    return <SystemLine event={event} authorName={authorName} />;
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
        className="flex min-h-0 flex-1 flex-col justify-end-safe gap-5 overflow-y-auto outline-none"
      >
        {/* #469: the loading line lies over the top and takes no room, so it does not push what is read; always there,
            with the gap it would add taken back, so it never moves the rest when it shows. */}
        <div className="sticky top-0 z-10 -mb-5 h-0 shrink-0">
          {log.loadingOlder && <HistoryLoader kind="earlier" />}
        </div>
        {log.history.kind === "loading" && <HistoryLoader kind="opening" since={openedAt} />}
        {log.history.kind === "failed" && <LoadError message={log.history.message} onRetry={log.retryHistory} />}
        {atStart && (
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
        {!atStart && <div aria-hidden="true" className="min-h-0 flex-1" />}
        {log.olderFailed && !log.loadingOlder && (
          <HistoryLoader kind="earlier-failed" onRetry={() => void log.loadOlder()} />
        )}
        {/* A run's state (#18) has no line of its own in the conversation: while it works, the Room shows the
            working line, and then its reply (#19); stopped or failed, the working line says so until dismissed (#20). */}
        {shown.map((event) => (
          <Fragment key={`event-${event.seq}`}>
            {dayAbove(`event-${event.seq}`)}
            <ConversationItem event={event} deps={depsOf(event)} draw={() => itemOf(event)} />
          </Fragment>
        ))}
        {log.pending.map((message) => (
          <Fragment key={`pending-${message.eventId}`}>
            {dayAbove(`pending-${message.eventId}`)}
            <ConversationItem
              event={message}
              deps={[user.name, mentionNames(message.mentions?.mentions)]}
              draw={() => (
                <MessageBubble
                  side="end"
                  actor="self"
                  {...(message.status === "sent"
                    ? { state: "default" }
                    : message.status === "sending"
                      ? { state: "sending", writtenAt: message.writtenAt }
                      : { state: "notSent", onRetry: () => latest.current.log.retry(message.eventId) })}
                  authorName={user.name}
                  text={message.text}
                  mentionSpans={message.mentions?.mentionSpans}
                  nameOf={nameOf}
                />
              )}
            />
          </Fragment>
        ))}
        {atBottom && (
          <LiveWorkingLine live={log.live} agentName={agentName} runs={runs} notices={notices} placement="inline" />
        )}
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
      {!atBottom && (
        <LiveWorkingLine live={log.live} agentName={agentName} runs={runs} notices={notices} placement="pinned" />
      )}
    </>
  );
}
