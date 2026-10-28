import type { ConnectionSyncResponse } from "@agora/contracts";
import { useCallback } from "react";
import { type ApiClient, fetchConnectionSync } from "@/lib/api.ts";
import { useReading } from "./use-reading.ts";

export type ConnectionSync = {
  /** `null` until the first answer. */
  sync: ConnectionSyncResponse | null;
  /** The last reading failed; the one on screen, if any, is older. `not-found`: the API does not show it to them. */
  failure: "not-found" | "failed" | null;
  /** The state the API answered to a change (the selection), shown at once. */
  replace: (sync: ConnectionSyncResponse) => void;
};

/**
 * How the sync of a Connection stands, read again while it syncs. A reading that failed is tried again on the same
 * beat, so the state comes back when the API does, without a click.
 */
export function useConnectionSync(client: ApiClient, connectionId: string, onSignedOut: () => void): ConnectionSync {
  const read = useCallback(
    (signal: AbortSignal) => fetchConnectionSync(client, connectionId, signal),
    [client, connectionId],
  );
  const { value, failure, change } = useReading(
    read,
    (sync, failed) => (failed === null ? sync?.status === "syncing" : failed.failure !== "refused"),
    onSignedOut,
  );
  return {
    sync: value,
    failure: failure === null ? null : failure.failure === "refused" ? "not-found" : "failed",
    replace: (next) => change(() => next),
  };
}
