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
  const [retrying, setRetrying] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [presence, setPresence] = useState<Presence>({ kind: "out" });
  const [connection, setConnection] = useState<{ callId: string; url: string; token: string } | null>(null);
  // Each join asked for, and the call it is for; a Leave, or another call, while the token is on its way makes the
  // answer late, and it is dropped.
  const joinAttempt = useRef<{ seq: number; callId: string | null }>({ seq: 0, callId: null });
  // The start whose last attempt got no definite answer: the same call sent again keeps its eventId.
  const pendingStart = useRef<{ eventId: string; key: string } | null>(null);
  // The start and the end of a call change it; its lines do not, and reading again on each would cost a request a line.
  const lastCallEvent =
    events.findLast((event) => event.type === "call.started" || event.type === "call.ended") ?? null;
  const callSeq = lastCallEvent?.seq;
  const active = call !== null && call.state === "active";
  const activeCallId = active ? call.callId : null;

  // The call ended, or another took its place: whoever was in it is out, and the call now going on is joined anew,
  // with a token of its own. A join already on its way for that call (the one just started) goes on.
  useEffect(() => {
    setConnection((current) => (current?.callId === activeCallId ? current : null));
    if (joinAttempt.current.callId === activeCallId && activeCallId !== null) return;
    joinAttempt.current = { seq: joinAttempt.current.seq + 1, callId: null };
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

  /**
   * Starts the call and joins it; resolves with the message to show when it did not start, or `null` when it did.
   * #1244 (ADR-0143): with a meeting link the call is in that external meeting, and there is no audio of the Room to join.
   */
  async function start(agentIds: string[], meetingUrl?: string): Promise<string | null> {
    const key = JSON.stringify([agentIds, meetingUrl ?? null]);
    if (pendingStart.current?.key !== key) pendingStart.current = { eventId: crypto.randomUUID(), key };
    // ADR-0138: no meeting link, so the call is inside the Room.
    const result = await startRoomCall(client, roomId, {
      eventId: pendingStart.current.eventId,
      agentIds,
      ...(meetingUrl !== undefined && { meetingUrl }),
    });
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unavailable"))
      pendingStart.current = null;
    if (result.ok) {
      setCall(result.value);
      if (meetingUrl === undefined) void join(result.value.callId);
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
    const attempt = { seq: joinAttempt.current.seq + 1, callId };
    joinAttempt.current = attempt;
    setPresence({ kind: "joining" });
    const result = await joinRoomCall(client, roomId);
    if (attempt !== joinAttempt.current) return;
    joinAttempt.current = { seq: attempt.seq, callId: null };
    if (result.ok) {
      // The API answers for the call going on when it is asked; one that took the place of this call is not joined
      // without the person asking for it.
      if (result.value.callId === callId) setConnection({ callId, url: result.value.url, token: result.value.token });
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
    joinAttempt.current = { seq: joinAttempt.current.seq + 1, callId: null };
    setConnection(null);
    setPresence({ kind: "out" });
  }

  /** The media server let the person go: the channel closed, or it could not take them in. */
  function gone(reason: "left" | "failed") {
    setConnection(null);
    setPresence(reason === "failed" ? { kind: "failed", message: CONNECT_FAILED } : { kind: "out" });
  }

  /** Ends the call; resolves with whether it ended. */
  async function end(): Promise<boolean> {
    if (call === null) return false;
    setEnding(true);
    setEndError(null);
    const result = await endRoomCall(client, roomId, call.callId);
    setEnding(false);
    if (result.ok) {
      setCall(null);
      return true;
    }
    if (result.failure === "refused") setEndError(result.message);
    else if (result.failure === "unauthenticated") onSignedOut();
    else setEndError(failureText(result.failure));
    return false;
  }

  /**
   * #1244 (ADR-0143): the meeting refused the agents, or they went out of it: the call ends, and a new one brings the
   * same agents to the same meeting. One Room has one call at a time, so the end comes first.
   */
  async function retry() {
    if (call === null || call.meetingUrl === null) return;
    const { meetingUrl } = call;
    const agentIds = call.agents.map((agent) => agent.agentId);
    setRetrying(true);
    if (await end()) {
      const failure = await start(agentIds, meetingUrl);
      if (failure !== null) setEndError(failure);
    }
    setRetrying(false);
  }

  return {
    call: active ? call : null,
    answered,
    start,
    end,
    ending,
    retry,
    retrying,
    endError,
    presence,
    connection: connection?.callId === activeCallId ? connection : null,
    join: () => void join(),
    leave,
    gone,
  };
}
