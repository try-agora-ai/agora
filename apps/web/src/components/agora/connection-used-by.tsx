import type { ConnectionUsersResponse } from "@agora/contracts";
import { Layers } from "lucide-react";
import { useCallback, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchConnectionUsers } from "@/lib/api.ts";
import { collectionPath } from "@/lib/route.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LoadError } from "./load-error.tsx";

type Collections = ConnectionUsersResponse["collections"];

/** #429: the reading of a Connection's Used by, the Collections that hold it; `collections` is `null` until read. */
export function useConnectionUsers(
  client: ApiClient,
  connectionId: string,
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
  onSignedOut: () => void,
) {
  const [collections, setCollections] = useState<Collections | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchConnectionUsers(client, connectionId, signal), [client, connectionId]),
    (result) => {
      if (result.ok) {
        setCollections(result.value.collections);
        setError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );
  return { collections, error, pending: reading.pending, retry: reading.retry };
}

/**
 * #429: a Connection's Used by, as a Tool's: the Collections that hold any of its content, each opening its page.
 * Choosing what a Collection holds is done in the Collection's editor.
 */
export function ConnectionUsedBy({
  users,
  onOpenCollection,
}: {
  users: ReturnType<typeof useConnectionUsers>;
  onOpenCollection: (collectionId: string) => void;
}) {
  const { collections, error, pending, retry } = users;
  return (
    <div className="flex flex-col gap-3">
      {error !== null && <LoadError message={error} pending={pending} onRetry={retry} />}
      {collections?.length === 0 && (
        <LibraryEmpty title="Not used yet" description="Add its content to a Collection in the Collection's editor." />
      )}
      {collections !== null && collections.length > 0 && (
        <ul aria-label="Collections with this connection" className="flex flex-col border-t border-border">
          {collections.map((collection) => (
            <li key={collection.id} className="flex min-h-14 items-center border-b border-border px-4 text-sm">
              <a
                href={collectionPath(collection.id)}
                onClick={(event) => {
                  event.preventDefault();
                  onOpenCollection(collection.id);
                }}
                className="flex items-center gap-3 font-medium hover:underline"
              >
                <Layers aria-hidden className="size-4 text-muted-foreground" />
                {collection.name}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
