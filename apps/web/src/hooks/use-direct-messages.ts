import type { DirectMessageSummary } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchDirectMessage,
  fetchDirectMessages,
  openDirectMessage,
} from "@/lib/api.ts";

type Options = {
  client: ApiClient;
  /** The list shows in Work: entering it reads it again. */
  enabled: boolean;
  onSignedOut: () => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  /**
   * How often the list is read again while it shows, for what the other person writes: the live notice of a direct
   * message comes in a later slice (#1160, out of scope).
   */
  refreshMs?: number;
};

const REFRESH_MS = 30_000;

/** ADR-0135: the person's direct messages for Work's sidebar, the most recent activity first, with what is unread. */
export function useDirectMessages({ client, enabled, onSignedOut, failureText, refreshMs = REFRESH_MS }: Options) {
  const [directMessages, setDirectMessages] = useState<DirectMessageSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The direct messages this tab opened or read by id, which the list may leave out (the other's, still empty): Work
   * still knows each of them as a direct message, whatever the list says.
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

  const find = (id: string) => directMessages?.find((listed) => listed.id === id) ?? known.get(id);

  return {
    directMessages,
    /** The direct message of this Room id, from the list or from what this tab opened or read. */
    find,
    /** Reads whether the Room is a direct message of the person's, for one opened by its address. */
    lookup: useCallback(
      async (roomId: string, signal?: AbortSignal) => {
        const result = await fetchDirectMessage(client, roomId, signal);
        if (result.ok) remember(result.value);
      },
      [client, remember],
    ),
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
