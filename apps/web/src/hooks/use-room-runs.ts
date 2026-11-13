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

  /** Whether the stop went through, or the run had ended already; a stop already being sent counts as one. */
  async function stop(targetRun: Run): Promise<boolean> {
    if (sending.current.has(targetRun.runId)) return true;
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
    if (result.ok || terminal(targetRun.runId)) return true;
    setBusy((current) => {
      const next = new Set(current);
      next.delete(targetRun.runId);
      return next;
    });
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return false;
    }
    const message = result.failure === "refused" ? result.message : failureText(result.failure);
    setErrors((current) => new Map(current).set(targetRun.runId, message));
    return false;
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
    /**
     * ADR-0117, "Stop and send": stops, with no confirmation, every run of `agentIds` at work in the Room (ADR-0071);
     * true once every stop went through, so the message that follows is a fresh request.
     */
    async stopAgents(agentIds: string[]): Promise<boolean> {
      const atWork = [...latest.current.values()].filter(
        (run) => agentIds.includes(run.agentId) && (run.status === "working" || run.status === "awaiting_approval"),
      );
      const stopped = await Promise.all(atWork.map(stop));
      return stopped.every(Boolean);
    },
    confirm() {
      if (confirming) void stop(confirming);
    },
  };
}
