import type { DirectMessageSummary } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchDirectMessages, openDirectMessage } from "@/lib/api.ts";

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

  return {
    directMessages,
    error,
    pending: reading.pending,
    retry,
    /**
     * Opens the direct message with the person and puts it first. Resolves with it, or with what to show when it did
     * not open.
     */
    async open(userId: string): Promise<{ ok: true; value: DirectMessageSummary } | { ok: false; message: string }> {
      const result = await openDirectMessage(client, userId);
      if (result.ok) {
        const opened = result.value;
        setDirectMessages((shown) => [opened, ...(shown ?? []).filter(({ id }) => id !== opened.id)]);
        return { ok: true, value: opened };
      }
      if (result.failure === "unauthenticated") onSignedOut();
      if (result.failure === "refused") return { ok: false, message: "This person isn't in the workspace anymore." };
      return { ok: false, message: "Couldn't open the direct message. Try again." };
    },
    /** The person read the direct message up to its end: nothing of it is unread anymore. */
    read(id: string) {
      setDirectMessages((shown) => shown?.map((each) => (each.id === id ? { ...each, unread: 0 } : each)) ?? null);
    },
  };
}
