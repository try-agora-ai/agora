import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAfter } from "@/hooks/use-after.ts";
import { SLOW_AREA_MS } from "./area-loading.tsx";

type Props = {
  /** The plural the states name: "agents". */
  noun: string;
  /** Why the reading failed; `null` while it has not. */
  error: string | null;
  /** A retry is on its way: Try again waits for it. */
  pending: boolean;
  onRetry: () => void;
};

/**
 * Prototype: Library / LibraryListContent (agora-design-system#8, #423), a Library list while it loads and when it fails;
 * the page draws the list itself once it is read.
 */
export function LibraryListContent({ noun, error, pending, onRetry }: Props) {
  if (error !== null) {
    return (
      <div role="alert" className="flex flex-col items-center gap-2.5 border-b border-border px-6 py-13 text-center">
        <h2 className="text-base font-medium">Couldn’t load {noun}</h2>
        <p className="max-w-105 text-13 leading-relaxed text-muted-foreground">{error} Your data is unchanged.</p>
        <Button variant="outline" disabled={pending} onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  return <LibraryLoading noun={noun} />;
}

/** #476: a Library list while it is read: nothing for a second (#111), then the shape of its rows. */
export function LibraryLoading({ noun }: { noun: string }) {
  const [since] = useState(() => Date.now());
  // #111/#476: a quick reading must not flash a skeleton.
  const slow = useAfter(since, SLOW_AREA_MS);
  return (
    <div aria-busy className="min-h-60">
      <span role="status" aria-label={`Loading ${noun}`} className="sr-only">
        Loading {noun}
      </span>
      {slow && (
        <div data-library-skeleton aria-hidden className="border-t border-border">
          {[1, 2, 3].map((row) => (
            <div key={row} className="flex min-h-18 items-center gap-3 border-b border-border px-4 py-3">
              <Skeleton className="size-8 rounded-lg" />
              <span className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-[30%]" />
                <Skeleton className="h-3 w-[65%]" />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
