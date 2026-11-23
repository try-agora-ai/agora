import type { ProblemCode, RealtimeTyping, RoomEvent } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ApiClient,
  type ApiFailure,
  fetchRoom,
  fetchRoomEvents,
  type MessageParts,
  postMessage,
  type RefusedMention,
} from "@/lib/api.ts";
import { createLiveRoom, type LiveAuthor } from "@/lib/live-room.ts";
import { loadMarkdown } from "@/lib/load-markdown.ts";
import { mergeRoomEvents } from "@/lib/merge-room-events.ts";
import { forgetOpenedUpTo, forgetWrittenUpTo, isCurrentReading, openOutbox, reopenOutbox } from "@/lib/outbox.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { createRoomSync } from "@/lib/room-sync.ts";
import type { Outgoing, SendAttempt } from "@/lib/send-queue.ts";
import { useReadRetry } from "./use-read-retry.ts";
import { useReadSignal } from "./use-read-signal.ts";
import { useReplyCounts } from "./use-reply-counts.ts";

type History = { kind: "loading" } | { kind: "loaded" } | { kind: "failed"; message: string };

type Options = {
  client: ApiClient;
  realtime: Realtime;
  roomId: string;
  /** #470: the page requested alongside the Room; retries never reuse it. */
  initialHistory?: ReturnType<typeof fetchRoomEvents>;
  /** #365: the Room's last seq when this opening read it; what is written in it is sent with it. */
  openedAtSeq: number | undefined;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The API refused a message the person wrote: the message, what to fix and, for a mention, which one (#17). */
  onRefused: (
    outgoing: Outgoing,
    message: string,
    mention?: RefusedMention,
    code?: ProblemCode,
    queueLimit?: number,
  ) => void;
  /** The person stopped being a member while the Room is open (#14), or was suspended in it (#310). */
  onEnded: (reason: "not_a_member" | "suspended") => void;
  /** #1231: the API refused a message after its Room was closed; without it, the message is dropped as before. */
  onRefusedAfterClosing?: (outgoing: Outgoing) => void;
};

const NOT_FOUND_TEXT = "Room not found.";
// How long a quoted request the API did not answer waits before it is fetched again (#19).
const QUOTE_RETRY_MS = 5_000;

type TypingAuthor = RealtimeTyping["typing"][number];

/**
 * #320: the start of each agent's step, kept here so the working line can mount again (scrolled up, it moves above
 * the composer) without losing the time. The server says how long the step has been, so the start is when the line
 * arrived minus that; a line that arrives late only puts the start later, so while the step goes on, the earliest
 * start seen is kept, and the same step sent again neither starts the time over nor makes it jump.
 */
function withStepStarts(shown: LiveAuthor[], incoming: TypingAuthor[], arrivedAt: number): LiveAuthor[] {
  return incoming.map((author) => {
    if (author.type === "user") return author;
    if (!author.step) return { type: "agent", id: author.id };
    // #873: a wait shows no time, only whom it waits for.
    if (author.step.kind === "waiting_for_run")
      return { type: "agent", id: author.id, step: { kind: author.step.kind, agentId: author.step.agentId } };
    const said = arrivedAt - author.step.elapsedMs;
    const before = shown.find((known) => known.type === "agent" && known.id === author.id);
    const kept = before?.type === "agent" && before.step?.kind === author.step.kind ? before.step.startedAt : said;
    return {
      type: "agent",
      id: author.id,
      step: {
        kind: author.step.kind,
        startedAt: Math.min(kept, said),
      },
    };
  });
}

/**
 * The log of one Room as this browser knows it (#13): the history loaded over HTTP, then every new event over the
 * tab's realtime connection, kept contiguous by seq; and the messages this person wrote that have no seq yet,
 * sent in order and retried by themselves until the Room stores them, also while another Room is open.
 */
export function useRoomLog({
  client,
  realtime,
  roomId,
  initialHistory,
  openedAtSeq,
  failureText,
  onSignedOut,
  onRefused,
  onEnded,
  onRefusedAfterClosing,
}: Options) {
  const readSignal = useReadSignal(client, roomId);
  const [events, setEvents] = useState<RoomEvent[]>([]);
  const [pending, setPending] = useState<Outgoing[]>([]);
  // #467: apart from the log, so someone typing or the same people present never render the conversation; one for
  // each Room opened, since the view of a Room is drawn anew for each.
  const live = useRef(createLiveRoom()).current;
  const [history, setHistory] = useState<History>({ kind: "loading" });
  const [loadingOlder, setLoadingOlder] = useState(false);
  // An older page failed: it waits for "Try again" instead of being asked again on every scroll.
  const [olderFailed, setOlderFailed] = useState(false);
  // #19: requests that replies quote and that are older than the loaded history, fetched one by one.
  const [quoted, setQuoted] = useState<ReadonlyMap<number, RoomEvent>>(new Map());
  const askedQuoted = useRef(new Set<number>());
  const quoteRetries = useRef(new Set<ReturnType<typeof setTimeout>>());
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const retryHistory = useRef<(() => Promise<void>) | null>(null);
  const historyReading = useReadRetry(
    useCallback(async () => {
      await retryHistory.current?.();
    }, []),
    () => undefined,
    false,
  );
  const queueOfRoom = useRef<ReturnType<typeof openOutbox>["queue"] | null>(null);
  const syncOfRoom = useRef<ReturnType<typeof createRoomSync> | null>(null);
  // #450: the one way events join the log on screen, so every path also confirms what the queue holds.
  const addEventsOfRoom = useRef<((incoming: RoomEvent[]) => void) | null>(null);
  // Read through refs, so a new callback from the parent does not reload the Room.
  const callbacks = useRef({ failureText, onSignedOut, onRefused, onEnded, onRefusedAfterClosing });
  callbacks.current = { failureText, onSignedOut, onRefused, onEnded, onRefusedAfterClosing };
  // Read when the Room opens: a later reading of it does not reopen the Room nor start another access period.
  const openedAt = useRef(openedAtSeq);
  openedAt.current = openedAtSeq;

  const failureMessage = useCallback((failure: ApiFailure | "not_found") => {
    if (failure === "unauthenticated") {
      callbacks.current.onSignedOut();
      return null;
    }
    return failure === "not_found" ? NOT_FOUND_TEXT : callbacks.current.failureText(failure);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setEvents([]);
    setPending([]);
    setQuoted(new Map());
    askedQuoted.current = new Set();
    const retries = quoteRetries.current;
    setHistory({ kind: "loading" });

    const addEvents = (incoming: RoomEvent[]) => {
      if (!current) return;
      setEvents((shown) => mergeRoomEvents(shown, incoming));
      // A send whose reply was lost may still have been stored: once its eventId is in the log, it is not pending; one
      // the API stored stays on screen until the log reaches its seq (#450).
      queue.confirm(
        incoming.map((event) => event.eventId),
        incoming.map((event) => event.seq),
      );
    };
    const sync = createRoomSync({
      fetchAfter: async (after) => {
        const page = await fetchRoomEvents(client, roomId, { after }, controller.signal);
        if (page.ok) return page.value.events;
        if (page.failure === "unauthenticated") callbacks.current.onSignedOut();
        return null;
      },
      apply: addEvents,
    });
    syncOfRoom.current = sync;
    addEventsOfRoom.current = addEvents;
    /**
     * #365: reads the Room again now, for what is written after the API refused a message written before a suspension.
     * A failure of the network or the API is read again by the next attempt to send; a 404 is the person without
     * access again, and what they wrote goes, as with the 404 of a send. Like every answer here, it acts only on the
     * opening it was asked in: a 404 that arrives after the Room opened again takes nothing written since.
     */
    const readAgain = () => {
      let reading: Promise<{ lastSeq: number | undefined } | null> | null = null;
      const read = () => {
        // #365: the outbox still needs this reading after the view closes; the API client bounds its lifetime.
        reading ??= fetchRoom(client, roomId).then((result) => {
          // The queue learns every answer: what waits for this reading goes with it, whatever opened since.
          if (
            !result.ok &&
            (result.failure === "unreachable" || result.failure === "unexpected" || result.failure === "unavailable")
          )
            reading = null;
          if (!result.ok && result.failure === "not_found") forgetOpenedUpTo(client, roomId, read);
          // #397: the view only from a reading of its own period, while it is open. The answer of an older one, whatever
          // it is, neither ends the Room nor signs the person out.
          if (current && isCurrentReading(client, roomId, read) && !result.ok) {
            if (result.failure === "unauthenticated") callbacks.current.onSignedOut();
            if (result.failure === "not_found") callbacks.current.onEnded("not_a_member");
          }
          return result.ok ? { lastSeq: result.value.lastSeq } : null;
        });
        return reading;
      };
      void read();
      return read;
    };
    // The queue outlives this view: what is still being sent goes on while another Room is open (#13).
    const { queue, close: closeOutbox } = openOutbox(
      client,
      roomId,
      {
        send: async (eventId, text, mentions, writtenAtSeq): Promise<SendAttempt> => {
          const result = await postMessage(client, roomId, {
            eventId,
            text,
            ...mentions,
            ...(writtenAtSeq !== undefined && { openedAtSeq: writtenAtSeq }),
          });
          if (result.ok) return { kind: "sent", event: result.value };
          switch (result.failure) {
            case "refused":
              return result.mention
                ? {
                    kind: "refused",
                    message: result.message,
                    mention: result.mention,
                    code: result.code,
                    queueLimit: result.queueLimit,
                  }
                : { kind: "refused", message: result.message, code: result.code };
            case "unreachable":
            case "unexpected":
            case "unavailable":
            // #652: a message does not need the Library; should a 503 say so anyway, it is tried again all the same.
            case "library_unavailable":
              return { kind: "retry" };
            case "unauthenticated":
              callbacks.current.onSignedOut();
              return { kind: "stop" };
            case "not_found":
            // #365: written before a suspension that came and went; the API is the one that knows the order. The
            // person is back, so what they write next goes with the Room read again, not with this old opening.
            case "suspended_since_opened":
              if (result.failure === "suspended_since_opened") reopenOutbox(client, roomId, eventId, readAgain());
              // #310 (#3, P5): the person is no longer in the Room, removed or suspended. What they wrote until then goes
              // with it, here or while another Room is open, so it neither shows again nor is sent if the Room opens
              // once more; what they wrote after access came back stays, so a late 404 does not take it.
              forgetWrittenUpTo(client, roomId, eventId);
              return { kind: "stop" };
            default:
              return result satisfies never;
          }
        },
        onChange: (outgoing) => current && setPending(outgoing),
        onSent: (event) => void sync.receive([event]),
        onRefused: (outgoing, message, mention, code, queueLimit) => {
          if (current) callbacks.current.onRefused(outgoing, message, mention, code, queueLimit);
          else callbacks.current.onRefusedAfterClosing?.(outgoing);
        },
      },
      openedAt.current,
    );
    queueOfRoom.current = queue;

    let unfollow: (() => void) | undefined;
    let historyFailed = false;
    let readingHistory = false;
    // The connection came back: what waits to be sent goes now instead of at its next attempt.
    const stopListening = realtime.onStatus((status) => {
      if (status === "open") {
        queue.wake();
        if (historyFailed) void loadHistory();
      }
      if (status === "offline") {
        queue.connectionLost();
        sync.replay();
      }
    });
    // Downloaded alongside the history, never rejects: a download that fails resolves `null`.
    const markdown = loadMarkdown();
    let firstPage = initialHistory;
    async function loadHistory() {
      if (readingHistory || !current) return;
      readingHistory = true;
      historyFailed = false;
      setHistory({ kind: "loading" });
      const reading = firstPage ?? fetchRoomEvents(client, roomId, undefined, controller.signal);
      firstPage = undefined;
      const result = await reading;
      if (!current) return;
      if (!result.ok) {
        // The Room was read a moment ago: a 404 now means the person was removed in between, the same end as a
        // removal while the Room is open (#14).
        if (result.failure === "not_found") {
          callbacks.current.onEnded("not_a_member");
          return;
        }
        const message = failureMessage(result.failure);
        readingHistory = false;
        historyFailed = true;
        if (message !== null) setHistory({ kind: "failed", message });
        return;
      }
      // #457: the history shows once the Markdown parser is in too, so no agent's reply changes height when it gets
      // formatted; a parser that failed to download leaves the replies as written. Only the messages wait for it: a
      // refusal above is shown at once (the 2nd round of the review of #492).
      await markdown;
      if (!current) return;
      addEvents(result.value.events);
      sync.start(result.value.lastSeq);
      readingHistory = false;
      setHistory({ kind: "loaded" });
      // Following starts from where the history ends, so the stream sends exactly what came after it.
      unfollow = realtime.follow(roomId, {
        position: () => sync.position(),
        replay: (through) => sync.replay(through),
        event: (event) => void sync.receive([event]),
        // Founder's decision (#14): a person removed while the Room is open sees "Room not found".
        ended: (reason) => current && callbacks.current.onEnded(reason),
        typing: (authors) => {
          if (!current) return;
          const arrivedAt = Date.now();
          live.setTyping((shown) => withStepStarts(shown, authors, arrivedAt));
        },
        presence: (people) => live.setPresent(people),
      });
    }
    const backOnline = () => {
      if (historyFailed) void loadHistory();
    };
    window.addEventListener("online", backOnline);
    retryHistory.current = loadHistory;
    void loadHistory();
    return () => {
      controller.abort();
      sync.close();
      current = false;
      retryHistory.current = null;
      window.removeEventListener("online", backOnline);
      unfollow?.();
      stopListening();
      closeOutbox();
      queueOfRoom.current = null;
      syncOfRoom.current = null;
      addEventsOfRoom.current = null;
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
      // A quoted request still on its way answers into a set nobody reads, so it neither shows nor tries again.
      askedQuoted.current = new Set();
    };
  }, [client, realtime, roomId, failureMessage, initialHistory]);

  const firstSeq = events[0]?.seq;
  // seq has no gaps and starts at 1: anything above 1 on top means older events exist.
  const hasOlder = firstSeq !== undefined && firstSeq > 1;

  const loadOlder = useCallback(async () => {
    if (!hasOlder || loadingOlder || firstSeq === undefined) return;
    setLoadingOlder(true);
    setOlderFailed(false);
    const result = await fetchRoomEvents(client, roomId, { before: firstSeq }, readSignal());
    if (result.ok) addEventsOfRoom.current?.(result.value.events);
    else if (failureMessage(result.failure) !== null) setOlderFailed(true);
    setLoadingOlder(false);
  }, [client, roomId, firstSeq, hasOlder, loadingOlder, failureMessage]);

  /** The event at `seq` for the quote of a reply (#19), fetched alone when the history does not reach it yet. */
  const fetchQuoted = useCallback(
    async (seq: number) => {
      if (askedQuoted.current.has(seq)) return;
      askedQuoted.current.add(seq);
      const asked = askedQuoted.current;
      const result = await fetchRoomEvents(client, roomId, { after: seq - 1, limit: 1 }, readSignal());
      // The Room closed or another opened meanwhile: this answer is not its.
      if (asked !== askedQuoted.current) return;
      if (result.ok) {
        const event = result.value.events.find((candidate) => candidate.seq === seq);
        if (event) setQuoted((known) => new Map(known).set(seq, event));
        return;
      }
      if (result.failure === "unauthenticated") {
        callbacks.current.onSignedOut();
        return;
      }
      // Nothing re-renders the reply when only its quote failed: the request is fetched again by itself.
      if (result.failure !== "unreachable" && result.failure !== "unexpected" && result.failure !== "unavailable")
        return;
      const timer = setTimeout(() => {
        quoteRetries.current.delete(timer);
        asked.delete(seq);
        void fetchQuoted(seq);
      }, QUOTE_RETRY_MS);
      quoteRetries.current.add(timer);
    },
    [client, roomId],
  );

  /**
   * Loads older pages until the history reaches `seq` (#19: a quote leads to its request); resolves with whether it
   * did.
   */
  const loadThrough = useCallback(
    async (seq: number): Promise<boolean> => {
      let first = eventsRef.current[0]?.seq;
      while (first !== undefined && first > seq) {
        const result = await fetchRoomEvents(client, roomId, { before: first }, readSignal());
        if (!result.ok) {
          failureMessage(result.failure);
          return false;
        }
        const page = result.value.events;
        if (page.length === 0) return false;
        addEventsOfRoom.current?.(page);
        first = page[0]?.seq;
      }
      return first !== undefined;
    },
    [client, roomId, failureMessage],
  );

  /** Queues the message; it shows at once as sending and is retried until stored. */
  const send = useCallback((text: string, mentions?: MessageParts) => {
    queueOfRoom.current?.add(text, mentions);
  }, []);

  /** An event the API answered with (a change of members this person made): it joins the log in its seq. */
  const record = useCallback((event: RoomEvent) => {
    void syncOfRoom.current?.receive([event]);
  }, []);

  /** A decision answers with no event; catch up from the contiguous position, including every page. */
  const refresh = useCallback(async () => {
    const sync = syncOfRoom.current;
    let after = sync?.position();
    if (!sync || after === undefined) return false;
    while (syncOfRoom.current === sync) {
      const result = await fetchRoomEvents(client, roomId, { after }, readSignal());
      if (!result.ok) {
        failureMessage(result.failure);
        return false;
      }
      if (result.value.events.length === 0) return true;
      await sync.receive(result.value.events);
      const next = sync.position();
      if (next === undefined || next <= after) return false;
      after = next;
      if (after >= result.value.lastSeq) return true;
    }
    return false;
  }, [client, roomId, failureMessage]);

  /** "Try again": the messages not sent go again, in order, with the same `eventId`s. */
  const retry = useCallback((eventId: string) => {
    queueOfRoom.current?.retry(eventId);
  }, []);

  const newerCounts = useReplyCounts(client, roomId, events);
  return {
    retryHistory: historyReading.retry,
    newerCounts,
    events,
    pending,
    live,
    history,
    hasOlder,
    loadingOlder,
    olderFailed,
    loadOlder,
    quoted,
    fetchQuoted,
    loadThrough,
    send,
    retry,
    record,
    refresh,
  };
}
