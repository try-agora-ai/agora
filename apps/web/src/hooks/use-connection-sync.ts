import type { ConnectionSyncResponse } from "@agora/contracts";
import { useEffect, useRef, useState } from "react";
import { type ApiClient, fetchConnectionSync } from "@/lib/api.ts";

// How often the state of a Connection is read again while it syncs, or after a reading that failed (#257).
export const SYNC_POLL_MS = 5_000;

export type ConnectionSync = {
  /** `null` until the first answer. */
  sync: ConnectionSyncResponse | null;
  /** The last reading failed; the one on screen, if any, is older. `not-found`: the API does not show it to them. */
  failure: "not-found" | "failed" | null;
  /** The state the API answered to a change (the selection), shown at once. */
  replace: (sync: ConnectionSyncResponse) => void;
};

/**
 * How the sync of a Connection stands, read again every SYNC_POLL_MS while it syncs. A reading that failed is tried
 * again on the same beat, so the state comes back when the API does, without a click.
 */
export function useConnectionSync(client: ApiClient, connectionId: string, onSignedOut: () => void): ConnectionSync {
  const [sync, setSync] = useState<ConnectionSyncResponse | null>(null);
  const [failure, setFailure] = useState<ConnectionSync["failure"]>(null);
  const [reads, setReads] = useState(0);
  // Bumped by `replace`: a reading asked before the change answers about the state before it, and is dropped.
  const changes = useRef(0);

  useEffect(() => {
    // `reads` is what asks for this reading again.
    void reads;
    let current = true;
    const asked = changes.current;
    void fetchConnectionSync(client, connectionId).then((result) => {
      if (!current || asked !== changes.current) return;
      if (result.ok) {
        setSync(result.value);
        setFailure(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setFailure(result.failure === "refused" ? "not-found" : "failed");
    });
    return () => {
      current = false;
    };
  }, [client, connectionId, onSignedOut, reads]);

  const again = failure === "failed" || (failure === null && sync?.status === "syncing");
  useEffect(() => {
    if (!again) return;
    void reads;
    const timer = setTimeout(() => setReads((count) => count + 1), SYNC_POLL_MS);
    return () => clearTimeout(timer);
  }, [again, reads]);

  return {
    sync,
    failure,
    replace: (next) => {
      changes.current += 1;
      setSync(next);
      setFailure(null);
    },
  };
}
