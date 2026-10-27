import type { RoomEvent } from "@agora/contracts";
import { useRef, useState } from "react";
import { type ApiClient, type ApiFailure, stopRoomRun } from "@/lib/api.ts";

type Run = Extract<RoomEvent, { type: "run.state_changed" }>["payload"];
type Options = {
  client: ApiClient;
  roomId: string;
  events: RoomEvent[];
  onSignedOut: () => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
};

/** P10: stopping is confirmed by the log after any action already executing finishes. */
export function useRoomRuns({ client, roomId, events, onSignedOut, failureText }: Options) {
  const runs = new Map<string, Run>();
  for (const event of events) if (event.type === "run.state_changed") runs.set(event.payload.runId, event.payload);
  const latest = useRef(runs);
  latest.current = runs;
  const [selected, setSelected] = useState<Run | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const eventIds = useRef(new Map<string, string>());
  const terminal = (runId: string) => {
    const run = latest.current.get(runId);
    return run && !["queued", "working", "awaiting_approval"].includes(run.status);
  };
  const confirming = selected && !terminal(selected.runId) ? selected : null;

  async function stop(run: Run) {
    if (sending.current) return;
    sending.current = true;
    setBusy(run.runId);
    setError(null);
    const eventId = eventIds.current.get(run.runId) ?? crypto.randomUUID();
    eventIds.current.set(run.runId, eventId);
    const result = await stopRoomRun(client, roomId, run.runId, eventId);
    sending.current = false;
    if (result.ok || terminal(run.runId)) return;
    setBusy(null);
    if (result.failure === "unauthenticated") return onSignedOut();
    setError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  return {
    runs,
    confirming,
    busy: busy !== null && !terminal(busy),
    error,
    act(run: Run) {
      setError(null);
      if (run.status === "queued") void stop(run);
      else setSelected(run);
    },
    cancel() {
      setSelected(null);
      setError(null);
    },
    confirm() {
      if (confirming) void stop(confirming);
    },
  };
}
