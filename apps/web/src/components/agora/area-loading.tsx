import { useState } from "react";
import { useAfter } from "@/hooks/use-after.ts";

// Founder's decision (#111): a quick load shows nothing; the skeleton only after this long.
export const SLOW_AREA_MS = 1_000;

/**
 * #457: while the chunk of an area downloads, the skeleton the area showed before it was one, after #111's second.
 * #706: drawn without the Skeleton of `ui`, whose class merging is a third of the entry; who shows it gives the whole
 * look ("animate-pulse rounded-md bg-muted" and the size).
 */
export function AreaLoading({ className }: { className: string }) {
  const [since] = useState(() => Date.now());
  const slow = useAfter(since, SLOW_AREA_MS);
  return slow ? <div aria-hidden data-slot="skeleton" className={className} /> : null;
}
