import type { CallResponse, RoomEvent } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, type ApiFailure, endRoomCall, fetchActiveCall, startRoomCall } from "@/lib/api.ts";

/** How often the agents' states are read again while a call is going on: the bots report them only to the API. */
const POLL_MS = 5_000;

/**
 * #1043: the Room's Google Meet call: read when the Room opens, read again when the log brings an event of a call and
 * every few seconds while one is going on, so each agent's state follows; and the person's own start and end.
 * `enabled` is false where no call can be (a personal conversation, a server without a meeting bot), so nothing is
 * asked of the API there.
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
  // The start whose last attempt got no definite answer: the same call sent again keeps its eventId.
  const pendingStart = useRef<{ eventId: string; key: string } | null>(null);
  // The start and the end of a call change it; its lines do not, and reading again on each would cost a request a line.
  const lastCallEvent =
    events.findLast((event) => event.type === "call.started" || event.type === "call.ended") ?? null;
  const callSeq = lastCallEvent?.seq;
  const active = call !== null && call.state === "active";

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

  /** Starts the call; resolves with the message to show when it did not start, or `null` when it did. */
  async function start(meetingUrl: string, agentIds: string[]): Promise<string | null> {
    const key = JSON.stringify([meetingUrl, agentIds]);
    if (pendingStart.current?.key !== key) pendingStart.current = { eventId: crypto.randomUUID(), key };
    const result = await startRoomCall(client, roomId, { eventId: pendingStart.current.eventId, meetingUrl, agentIds });
    if (result.ok || (result.failure !== "unreachable" && result.failure !== "unavailable"))
      pendingStart.current = null;
    if (result.ok) {
      setCall(result.value);
      return null;
    }
    if (result.failure === "refused") return result.message;
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return failureText(result.failure);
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

  return { call: active ? call : null, answered, start, end, ending, endError };
}
