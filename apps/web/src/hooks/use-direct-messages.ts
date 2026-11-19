import type { DirectMessageSummary } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchDirectMessages, openDirectMessage } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";

type Options = {
  client: ApiClient;
  /** #1161: the person's channel says when the other person wrote in one of their direct messages. */
  realtime: Realtime;
  /** The list shows in Work: entering it reads it again. */
  enabled: boolean;
  onSignedOut: () => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  /**
   * How often the list is read again while it shows, for what the other person writes while no Room is followed: the
   * person's channel is open only with one (#1161).
   */
  refreshMs?: number;
};

const REFRESH_MS = 30_000;

/** ADR-0135: the person's direct messages for Work's sidebar, the most recent activity first, with what is unread. */
export function useDirectMessages({
  client,
  realtime,
  enabled,
  onSignedOut,
  failureText,
  refreshMs = REFRESH_MS,
}: Options) {
  const [directMessages, setDirectMessages] = useState<DirectMessageSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The direct messages this tab opened, which the list may leave out (the other's, still empty): the sidebar still marks
   * the one open.
   */
  const [known, setKnown] = useState<ReadonlyMap<string, DirectMessageSummary>>(new Map());
  const remember = useCallback((one: DirectMessageSummary) => setKnown((map) => new Map(map).set(one.id, one)), []);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchDirectMessages(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setError(null);
        setDirectMessages(result.value.directMessages);
      } else if (result.failure === "unauthenticated") onSignedOut();
      // A list already on screen stays as it is until the next reading.
      else setError(failureText(result.failure));
    },
    enabled,
  );

  const { retry } = reading;
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => void retry(), refreshMs);
    return () => clearInterval(timer);
  }, [enabled, refreshMs, retry]);

  useEffect(() => {
    if (!enabled) return;
    return realtime.onAttention((_, kind) => {
      if (kind === "direct_message") void retry();
    });
  }, [enabled, realtime, retry]);

  const find = (id: string) => directMessages?.find((listed) => listed.id === id) ?? known.get(id);

  return {
    directMessages,
    /** The direct message of this Room id, from the list or from what this tab opened. */
    find,
    error,
    pending: reading.pending,
    retry,
    /**
     * Opens the direct message with the person. The list is read again for where it goes, which is by its last activity,
     * not by being opened. Resolves with it, or with what to show when it did not open.
     */
    async open(userId: string): Promise<{ ok: true; value: DirectMessageSummary } | { ok: false; message: string }> {
      const result = await openDirectMessage(client, userId);
      if (result.ok) {
        remember(result.value);
        void retry();
        return { ok: true, value: result.value };
      }
      if (result.failure === "unauthenticated") onSignedOut();
      if (result.failure === "refused") return { ok: false, message: "This person isn't in the workspace anymore." };
      return { ok: false, message: "Couldn't open the direct message. Try again." };
    },
    /** The person read the direct message up to its end: nothing of it is unread anymore. */
    read(id: string) {
      setDirectMessages((shown) => shown?.map((each) => (each.id === id ? { ...each, unread: 0 } : each)) ?? null);
      setKnown((map) => {
        const one = map.get(id);
        return one ? new Map(map).set(id, { ...one, unread: 0 }) : map;
      });
    },
  };
}
