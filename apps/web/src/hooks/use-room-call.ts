import type { CallResponse, RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import {
  type ApiClient,
  type ApiFailure,
  endRoomCall,
  fetchActiveCall,
  joinRoomCall,
  startRoomCall,
} from "@/lib/api.ts";

/** How often the agents' states are read again while a call is going on: the bots report them only to the API. */
const POLL_MS = 5_000;

/** Where the person stands in the call, before the audio's own session takes over. */
type Presence = { kind: "out" } | { kind: "joining" } | { kind: "failed"; message: string };

const CONNECT_FAILED = "Couldn't connect to the call. Try again.";

/**
 * #1043: the Room's call: read when the Room opens, read again when the log brings an event of a call and every few
 * seconds while one is going on, so each agent's state follows; and the person's own start and end. #1215 (ADR-0138):
 * the call is inside the Room, and the person joins and leaves its audio: `connection` is where to connect while they
 * are in. `enabled` is false where no call can be (a personal conversation, a server without the call media), so
 * nothing is asked of the API there.
 */
export function useRoomCall({
  client,
  roomId,
  enabled,
  events,
  failureText,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  enabled: boolean;
  events: RoomEvent[];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
}) {
  const [call, setCall] = useState<CallResponse | null>(null);
  // #1070: whether the server answered a reading of the call. One without the meeting bot answers 404 to every route
  // of calls, and the Room then shows nothing of them, not even the Meetings of calls it had.
  const [answered, setAnswered] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [presence, setPresence] = useState<Presence>({ kind: "out" });
  const [connection, setConnection] = useState<{ url: string; token: string } | null>(null);
  // Each join asked for; a Leave while the token is on its way makes the answer late, and it is dropped.
  const joinAttempt = useRef(0);
  // The start whose last attempt got no definite answer: the same call sent again keeps its eventId.
  const pendingStart = useRef<{ eventId: string; key: string } | null>(null);
  // The start and the end of a call change it; its lines do not, and reading again on each would cost a request a line.
  const lastCallEvent =
    events.findLast((event) => event.type === "call.started" || event.type === "call.ended") ?? null;
  const callSeq = lastCallEvent?.seq;
  const active = call !== null && call.state === "active";
  const activeCallId = active ? call.callId : null;

  // The call ended: whoever was in it is out, and a call started later is joined anew, with a token of its own.
  useEffect(() => {
    if (activeCallId !== null) return;
    joinAttempt.current += 1;
    setConnection(null);
    setPresence({ kind: "out" });
  }, [activeCallId]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const read = () =>
      // A hidden tab does not poll; the read on its next change of the call brings it up to date.
      document.hidden && call !== null
        ? undefined
        : void fetchActiveCall(client, roomId, controller.signal).then((result) => {
            if (controller.signal.aborted || !result.ok) return;
            setAnswered(true);
            setCall(result.value.call);
          });
    read();
    const poll = active ? setInterval(read, POLL_MS) : undefined;
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [client, roomId, enabled, callSeq, active]);

  /** Starts the call and joins it; resolves with the message to show when it did not start, or `null` when it did. */
  async function start(agentIds: string[]): Promise<string | null> {
    const key = JSON.stringify(agentIds);
    if (pendingStart.current?.key !== key) pendingStart.current = { eventId: crypto.randomUUID(), key };
    // ADR-0138: no meeting link, so the call is inside the Room.
    const result = await startRoomCall(client, roomId, { eventId: pendingStart.current.eventId, agentIds });
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unavailable"))
      pendingStart.current = null;
    if (result.ok) {
      setCall(result.value);
      void join(result.value.callId);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
  }

  /** Asks the API for a token to the call's audio; `callId` is the call just started, before its reading arrives. */
  async function join(callId = activeCallId) {
    if (callId === null) return;
    const attempt = ++joinAttempt.current;
    setPresence({ kind: "joining" });
    const result = await joinRoomCall(client, roomId);
    if (attempt !== joinAttempt.current) return;
    if (result.ok) {
      setConnection({ url: result.value.url, token: result.value.token });
      setPresence({ kind: "out" });
      return;
    }
    if (result.failure === "unauthenticated") {
      setPresence({ kind: "out" });
      onSignedOut();
      return;
    }
    setPresence({
      kind: "failed",
      message: result.failure === "refused" ? result.message : failureText(result.failure),
    });
  }

  /** Leaves the audio, or drops the join on its way. */
  function leave() {
    joinAttempt.current += 1;
    setConnection(null);
    setPresence({ kind: "out" });
  }

  /** The media server let the person go: the channel closed, or it could not take them in. */
  function gone(reason: "left" | "failed") {
    setConnection(null);
    setPresence(reason === "failed" ? { kind: "failed", message: CONNECT_FAILED } : { kind: "out" });
  }

  async function end() {
    if (call === null) return;
    setEnding(true);
    setEndError(null);
    const result = await endRoomCall(client, roomId, call.callId);
    setEnding(false);
    if (result.ok) {
      setCall(null);
      return;
    }
    if (result.failure === "refused") setEndError(result.message);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setEndError(failureText(result.failure));
  }

  return {
    call: active ? call : null,
    answered,
    start,
    end,
    ending,
    endError,
    presence,
    connection,
    join: () => void join(),
    leave,
    gone,
  };
}
