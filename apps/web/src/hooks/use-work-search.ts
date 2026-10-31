import type { WorkSearchResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { type ApiClient, fetchWorkSearch } from "@/lib/api.ts";

// The search waits for the person to stop typing, and for a query the API takes (WorkSearchQuery).
const PAUSE_MS = 250;
const MIN_QUERY = 2;

export type WorkSearchState = {
  query: string;
  setQuery: (query: string) => void;
  /** A query long enough to search: the results take the place of the sidebar's list. */
  active: boolean;
  /** The answer to the query typed, `null` while it is on its way, `"failed"` when it could not be read. */
  results: WorkSearchResponse | "failed" | null;
};

/** #651: the search of Work, read again each time the query changes, the reading before cancelled. */
export function useWorkSearch(client: ApiClient, onSignedOut: () => void): WorkSearchState {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WorkSearchResponse | "failed" | null>(null);
  const term = query.trim();
  const active = term.length >= MIN_QUERY;

  useEffect(() => {
    setResults(null);
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchWorkSearch(client, term, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) setResults(result.value);
        else if (result.failure === "unauthenticated") onSignedOut();
        else setResults("failed");
      });
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, term, active, onSignedOut]);

  return { query, setQuery, active, results };
}
