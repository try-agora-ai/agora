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
  const [busy, setBusy] = useState(new Set<string>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const sending = useRef(new Set<string>());
  const eventIds = useRef(new Map<string, string>());
  const terminal = (runId: string) => {
    const run = latest.current.get(runId);
    return run && !["queued", "working", "awaiting_approval"].includes(run.status);
  };
  const confirming = selected && !terminal(selected.runId) ? selected : null;

  async function stop(targetRun: Run) {
    if (sending.current.has(targetRun.runId)) return;
    sending.current.add(targetRun.runId);
    setBusy((current) => new Set(current).add(targetRun.runId));
    setErrors((current) => {
      const next = new Map(current);
      next.delete(targetRun.runId);
      return next;
    });
    const eventId = eventIds.current.get(targetRun.runId) ?? crypto.randomUUID();
    eventIds.current.set(targetRun.runId, eventId);
    const result = await stopRoomRun(client, roomId, targetRun.runId, eventId);
    sending.current.delete(targetRun.runId);
    if (result.ok || terminal(targetRun.runId)) return;
    setBusy((current) => {
      const next = new Set(current);
      next.delete(targetRun.runId);
      return next;
    });
    if (result.failure === "unauthenticated") return onSignedOut();
    const message = result.failure === "refused" ? result.message : failureText(result.failure);
    setErrors((current) => new Map(current).set(targetRun.runId, message));
  }

  return {
    runs,
    confirming,
    busy: confirming !== null && busy.has(confirming.runId),
    error: confirming ? (errors.get(confirming.runId) ?? null) : null,
    act(run: Run) {
      if (run.status === "queued") void stop(run);
      else setSelected(run);
    },
    cancel() {
      setSelected(null);
    },
    confirm() {
      if (confirming) void stop(confirming);
    },
  };
}
