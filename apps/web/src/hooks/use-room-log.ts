import type { RoomEvent } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ApiClient, type ApiFailure, fetchRoomEvents, postMessage } from "@/lib/api.ts";

/** A message of this person that has no seq yet: on its way, or refused by the network and waiting for a retry. */
export type PendingMessage = { eventId: string; text: string; status: "sending" | "failed" };

type History = { kind: "loading" } | { kind: "loaded" } | { kind: "failed"; message: string };

type Options = {
  client: ApiClient;
  roomId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

const NOT_FOUND_TEXT = "Room not found.";

/** Adds events to a list kept in ascending seq, once each: the order is the Room's, never the browser's clock. */
function mergeBySeq(current: RoomEvent[], incoming: RoomEvent[]): RoomEvent[] {
  const bySeq = new Map(current.map((event) => [event.seq, event]));
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The log of one Room as this browser knows it: the confirmed events by seq, the messages still without a seq,
 * and the actions that send, retry and fetch older history.
 */
export function useRoomLog({ client, roomId, failureText, onSignedOut }: Options) {
  const [events, setEvents] = useState<RoomEvent[]>([]);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [history, setHistory] = useState<History>({ kind: "loading" });
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The highest seq on screen, read by the send that decides whether others wrote in between.
  const lastKnownSeq = useRef(0);

  const addEvents = useCallback((incoming: RoomEvent[]) => {
    lastKnownSeq.current = Math.max(lastKnownSeq.current, ...incoming.map((event) => event.seq));
    setEvents((current) => mergeBySeq(current, incoming));
    // A send whose reply was lost may still have been written: once its eventId is in the log, it is no longer pending.
    const confirmed = new Set(incoming.map((event) => event.eventId));
    setPending((current) => current.filter((message) => !confirmed.has(message.eventId)));
  }, []);

  const failureMessage = useCallback(
    (failure: ApiFailure | "not_found") => {
      if (failure === "unauthenticated") {
        onSignedOut();
        return null;
      }
      return failure === "not_found" ? NOT_FOUND_TEXT : failureText(failure);
    },
    [failureText, onSignedOut],
  );

  useEffect(() => {
    let current = true;
    lastKnownSeq.current = 0;
    setEvents([]);
    setPending([]);
    setHistory({ kind: "loading" });
    void fetchRoomEvents(client, roomId).then((result) => {
      if (!current) return;
      if (result.ok) {
        addEvents(result.value.events);
        setHistory({ kind: "loaded" });
        return;
      }
      const message = failureMessage(result.failure);
      if (message !== null) setHistory({ kind: "failed", message });
    });
    return () => {
      current = false;
    };
  }, [client, roomId, addEvents, failureMessage]);

  const firstSeq = events[0]?.seq;
  // seq has no gaps and starts at 1: anything above 1 on top means older events exist.
  const hasOlder = firstSeq !== undefined && firstSeq > 1;

  const loadOlder = useCallback(async () => {
    if (!hasOlder || loadingOlder || firstSeq === undefined) return;
    setLoadingOlder(true);
    const result = await fetchRoomEvents(client, roomId, { before: firstSeq });
    if (result.ok) addEvents(result.value.events);
    else failureMessage(result.failure);
    setLoadingOlder(false);
  }, [client, roomId, firstSeq, hasOlder, loadingOlder, addEvents, failureMessage]);

  /** Sends with this `eventId`; a retry passes the same one, so the API never writes the message twice. */
  const deliver = useCallback(
    async (eventId: string, text: string): Promise<{ refused: string } | null> => {
      setPending((current) => [
        ...current.filter((message) => message.eventId !== eventId),
        { eventId, text, status: "sending" },
      ]);
      const result = await postMessage(client, roomId, { eventId, text });
      if (result.ok) {
        let known = lastKnownSeq.current;
        addEvents([result.value]);
        // Others wrote between what is on screen and this message: fetch them page by page, or the log shows a hole.
        while (result.value.seq > known + 1) {
          const between = await fetchRoomEvents(client, roomId, { after: known });
          const reached = between.ok ? between.value.events.at(-1)?.seq : undefined;
          if (!between.ok || reached === undefined) break;
          addEvents(between.value.events);
          known = reached;
        }
        return null;
      }
      if (result.failure === "refused") {
        setPending((current) => current.filter((message) => message.eventId !== eventId));
        return { refused: result.message };
      }
      if (result.failure === "unauthenticated") onSignedOut();
      setPending((current) =>
        current.map((message) => (message.eventId === eventId ? { ...message, status: "failed" } : message)),
      );
      return null;
    },
    [client, roomId, addEvents, onSignedOut],
  );

  const send = useCallback((text: string) => deliver(crypto.randomUUID(), text), [deliver]);

  const retry = useCallback(
    (eventId: string) => {
      const message = pending.find((candidate) => candidate.eventId === eventId);
      if (message) void deliver(eventId, message.text);
    },
    [pending, deliver],
  );

  return { events, pending, history, hasOlder, loadingOlder, loadOlder, send, retry };
}
