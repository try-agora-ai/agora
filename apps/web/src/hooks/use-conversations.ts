import type { ConversationSummary } from "@agora/contracts";
import { useCallback, useRef, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  deleteConversation,
  fetchConversations,
  renameConversation,
} from "@/lib/api.ts";

type Options = {
  client: ApiClient;
  /** The history shows in Work: entering it reads the first page again. */
  enabled: boolean;
  onSignedOut: () => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
};

/** ADR-0086, #801: the person's conversations for the history in the sidebar, the most recent first, a page at a time. */
export function useConversations({ client, enabled, onSignedOut, failureText }: Options) {
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // What this tab started, which a list asked for before does not know yet.
  const started = useRef<ConversationSummary[]>([]);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchConversations(client, undefined, signal), [client]),
    (result) => {
      if (result.ok) {
        setError(null);
        const listed = result.value.conversations;
        setConversations([...started.current.filter((own) => !listed.some(({ id }) => id === own.id)), ...listed]);
        setNext(result.value.next);
      } else if (result.failure === "unauthenticated") onSignedOut();
      // A list already on screen stays as it is until the next reading.
      else setError(failureText(result.failure));
    },
    enabled,
  );

  const loadMore = async () => {
    if (next === undefined || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    const result = await fetchConversations(client, next);
    setLoadingMore(false);
    if (result.ok) {
      const page = result.value.conversations;
      // There is a next page only once the list was read, so `shown` is there.
      setConversations(
        (shown) =>
          shown && [...shown, ...page.filter((conversation) => !shown.some(({ id }) => id === conversation.id))],
      );
      setNext(result.value.next);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setMoreError(failureText(result.failure));
  };

  return {
    conversations,
    error,
    pending: reading.pending,
    retry: reading.retry,
    hasMore: next !== undefined,
    loadingMore,
    moreError,
    loadMore,
    /** The conversation the home just started goes first, as the API would list it. */
    add(conversation: ConversationSummary) {
      started.current = [conversation, ...started.current];
      setConversations((shown) => [conversation, ...(shown ?? []).filter(({ id }) => id !== conversation.id)]);
    },
    /** Resolves with what to show when it was not renamed, or `null`. */
    async rename(id: string, title: string): Promise<string | null> {
      const result = await renameConversation(client, id, title);
      if (result.ok) {
        const { title: renamed } = result.value;
        setConversations(
          (shown) => shown?.map((other) => (other.id === id ? { ...other, title: renamed } : other)) ?? null,
        );
        started.current = started.current.map((other) => (other.id === id ? { ...other, title: renamed } : other));
        return null;
      }
      if (result.failure === "refused") return result.message;
      if (result.failure === "unauthenticated") {
        onSignedOut();
        return null;
      }
      return "Couldn't rename the conversation. Try again.";
    },
    /** One already gone is gone: it leaves the list too. Resolves with what to show when it was not deleted, or `null`. */
    async remove(id: string): Promise<string | null> {
      const result = await deleteConversation(client, id);
      if (result.ok || result.failure === "not_found") {
        setConversations((shown) => shown?.filter((other) => other.id !== id) ?? null);
        started.current = started.current.filter((other) => other.id !== id);
        return null;
      }
      if (result.failure === "unauthenticated") {
        onSignedOut();
        return null;
      }
      return "Couldn't delete the conversation. Try again.";
    },
  };
}
