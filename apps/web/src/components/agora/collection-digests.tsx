import type { CollectionDigestResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchCollectionDigests } from "@/lib/api.ts";
import { LoadError } from "./load-error.tsx";

const day = (date: string) =>
  new Date(date).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

/** The Collection's existing tab and list patterns, with source links rather than editorial actions. */
export function CollectionDigests({
  client,
  collectionId,
  onSignedOut,
  failureText,
  onOpenRoom,
}: {
  client: ApiClient;
  collectionId: string;
  onSignedOut: () => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onOpenRoom: (roomId: string) => void;
}) {
  const [data, setData] = useState<CollectionDigestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => {
        // ADR-0116: discard the local view before reauthorizing; a failed refresh cannot preserve old content.
        setData(null);
        setError(null);
        return fetchCollectionDigests(client, collectionId, signal);
      },
      [client, collectionId],
    ),
    (result) => {
      if (result.ok) setData(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );
  useEffect(() => {
    const refresh = () => {
      void reading.retry();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [reading.retry]);
  if (error) return <LoadError message={error} pending={reading.pending} onRetry={reading.retry} />;
  if (!data) return <Skeleton role="status" aria-label="Loading weekly changes" className="h-16" />;
  return (
    <section aria-label="Weekly changes" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Weekly changes to decisions you can read.</p>
        <Button variant="outline" size="sm" disabled={reading.pending} onClick={() => void reading.retry()}>
          Refresh
        </Button>
      </div>
      {data.digests.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No weekly changes</EmptyTitle>
            <EmptyDescription>
              New decisions, replacements and withdrawals appear here after the week ends.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        data.digests.map((digest) => (
          <section
            key={digest.weekStart}
            aria-label={`Week of ${day(digest.weekStart)}`}
            className="flex flex-col gap-3"
          >
            <h2 className="text-sm font-semibold">Week of {day(digest.weekStart)}</h2>
            <ul className="flex flex-col gap-4 rounded-xl border border-border p-4">
              {digest.entries.map((entry) => (
                <li key={entry.versionId} className="flex flex-col items-start gap-2">
                  <Badge variant="secondary">
                    {entry.kind === "added"
                      ? "New decision"
                      : entry.kind === "superseded"
                        ? "Replaced decision"
                        : "Decision withdrawn"}
                  </Badge>
                  {entry.memory && (
                    <>
                      <p className="text-sm leading-normal wrap-anywhere">{entry.memory.statement}</p>
                      <div className="flex flex-wrap gap-2">
                        {entry.memory.sources.map((source) => (
                          <Button
                            key={source.seq}
                            variant="link"
                            size="sm"
                            onClick={() => entry.memory && onOpenRoom(entry.memory.roomId)}
                          >
                            Source #{source.seq} · {day(source.at)}
                          </Button>
                        ))}
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </section>
  );
}
