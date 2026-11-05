import type { RoomAgentKnowledgeResponse, RoomEvent } from "@agora/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchRoomAgentKnowledge } from "@/lib/api.ts";

type Options = {
  client: ApiClient;
  roomId: string;
  open: boolean;
  events: RoomEvent[];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

export function useRoomAgentKnowledge({ client, roomId, open, events, failureText, onSignedOut }: Options) {
  const [knowledge, setKnowledge] = useState<RoomAgentKnowledgeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Activity changes the snapshot's identity; a partial grant also refreshes on focus or an explicit read.
  const key = useMemo(() => ({ roomId, events }), [roomId, events]);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchRoomAgentKnowledge(client, key.roomId, signal), [client, key]),
    (result) => {
      if (result.ok) setKnowledge(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
    open,
    () => {
      setKnowledge(null);
      setError(null);
    },
  );
  const load = reading.load;
  const refresh = useCallback(() => {
    setKnowledge(null);
    setError(null);
    return load();
  }, [load]);

  useEffect(() => {
    if (!open) return;
    // ADR-0082: a partial grant can change the reason without writing a new Room event.
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [open, refresh]);
  return { knowledge, error, pending: open && reading.pending, refresh };
}
