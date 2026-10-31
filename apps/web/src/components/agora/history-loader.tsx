import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useAfter } from "@/hooks/use-after.ts";
import { cn } from "@/lib/utils.ts";

type Props =
  /** #471: `since`, the click that opened the Room, from which the second is counted; its mount by default. */
  | { kind: "opening"; since?: number | undefined }
  | { kind: "earlier" }
  | { kind: "earlier-failed"; onRetry: () => void };

// Founder's decision (#111): a quick load shows nothing; the skeleton only after this long.
const SLOW_OPENING_MS = 1_000;

// The shapes of Kind=Opening: side, block height and width, from the top.
const SKELETON = [
  { side: "start", className: "h-[72px] w-[420px]" },
  { side: "end", className: "h-11 w-[300px]" },
  { side: "start", className: "h-24 w-[480px]" },
  { side: "end", className: "h-11 w-[360px]" },
] as const;

/**
 * Figma: Conversation / History loader (380:23766). Opening: message-shaped skeleton while the first page of the
 * Room loads. Earlier: one line on top while an older page loads. Earlier failed: the same line, with Try again.
 */
export function HistoryLoader(props: Props) {
  if (props.kind === "opening") return <Opening since={props.since} />;
  if (props.kind === "earlier") {
    return (
      <div
        role="status"
        className="flex h-8 shrink-0 items-center justify-center gap-2 bg-background text-xs leading-normal text-muted-foreground"
      >
        <Spinner aria-hidden="true" className="text-primary" />
        Loading earlier messages…
      </div>
    );
  }
  return (
    <div className="flex h-8 shrink-0 items-center justify-center gap-2 text-xs leading-normal">
      <span className="text-muted-foreground">Couldn’t load earlier messages.</span>
      <Button variant="link" size="sm" className="h-auto p-0 text-xs font-medium" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

function Opening(props: { since: number | undefined }) {
  const [since] = useState(() => props.since ?? Date.now());
  const slow = useAfter(since, SLOW_OPENING_MS);
  if (!slow) return null;
  return (
    <div role="status" aria-label="Loading messages" className="flex flex-col gap-5">
      {SKELETON.map((shape) => (
        <div key={shape.className} className={cn("flex items-start gap-2", shape.side === "end" && "flex-row-reverse")}>
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <Skeleton className={cn("max-w-[80%] rounded-lg", shape.className)} />
        </div>
      ))}
    </div>
  );
}
