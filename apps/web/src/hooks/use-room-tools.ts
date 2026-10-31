import type { RoomEvent, RoomToolListResponse } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, type ApiFailure, fetchRoomTools } from "@/lib/api.ts";

type Options = {
  client: ApiClient;
  roomId: string;
  /** Whether Room settings is open: the Tools are read only then. */
  open: boolean;
  log: { events: RoomEvent[] };
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

const CHANGES: ReadonlySet<RoomEvent["type"]> = new Set([
  "agent.added",
  "agent.removed",
  "collection.added",
  "collection.removed",
]);

/**
 * #422: the Tools of the Room's agents for Room settings, read when the panel opens and again whenever the log has a
 * change of the Room's agents or Collections, the two that change which Tools apply (ADR-0064). Read only.
 */
export function useRoomTools({ client, roomId, open, log, failureText, onSignedOut }: Options) {
  const [tools, setTools] = useState<RoomToolListResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read through refs, so a new callback from the parent does not read the Tools again.
  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;
  const failureRef = useRef(failureText);
  failureRef.current = failureText;
  const changes = log.events.filter((event) => CHANGES.has(event.type)).length;

  useEffect(() => {
    // `changes` is read so each change of the Room's agents or Collections reads the Tools again.
    if (!open || changes < 0) return;
    const controller = new AbortController();
    let current = true;
    void fetchRoomTools(client, roomId, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) {
        setTools(result.value);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") signedOutRef.current();
      else setLoadError(failureRef.current(result.failure));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, roomId, open, changes]);

  return { tools, loadError };
}
