import type { WaitingOnYouResponse } from "@agora/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ApiClient, fetchWaiting } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";

// ADR-0119: read again on each notice of the person's channel, and this often anyway: an approval expires on its own.
const POLL_MS = 60_000;

export type WaitingState = {
  /** `null` until the first answer; `"failed"` when the last reading failed and nothing was read before. */
  waiting: WaitingOnYouResponse | "failed" | null;
  reload: () => Promise<void>;
};

/** ADR-0119: "Waiting on you", kept fresh by the person's realtime channel, for the page and the sidebar's badge. */
export function useWaiting(client: ApiClient, realtime: Realtime, onSignedOut: () => void): WaitingState {
  const [waiting, setWaiting] = useState<WaitingOnYouResponse | "failed" | null>(null);
  const reading = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++reading.current;
    const result = await fetchWaiting(client);
    // A later reading answered first: this one is older.
    if (mine !== reading.current) return;
    if (result.ok) setWaiting(result.value);
    else if (result.failure === "unauthenticated") onSignedOut();
    // A failure keeps what was read before, if anything.
    else setWaiting((current) => (current === null || current === "failed" ? "failed" : current));
  }, [client, onSignedOut]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload]);
  useEffect(() => realtime.onMention(() => void reload()), [realtime, reload]);
  useEffect(() => realtime.onAttention(() => void reload()), [realtime, reload]);

  return { waiting, reload };
}
