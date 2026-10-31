import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useAfter } from "@/hooks/use-after.ts";

// Founder's decision (#111): a quick load shows nothing; the skeleton only after this long.
export const SLOW_AREA_MS = 1_000;

/** #457: while the chunk of an area downloads, the skeleton the area showed before it was one, after #111's second. */
export function AreaLoading({ className }: { className: string }) {
  const [since] = useState(() => Date.now());
  const slow = useAfter(since, SLOW_AREA_MS);
  return slow ? <Skeleton className={className} /> : null;
}
