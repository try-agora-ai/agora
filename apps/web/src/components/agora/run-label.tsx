import { Clock } from "lucide-react";
import { useAfter } from "@/hooks/use-after.ts";

type Props = {
  /** Named only when the message has several runs waiting. */
  agentName?: string | undefined;
  /** When the message was posted. */
  since: number;
  onRemove?: (() => void) | undefined;
};

// #873: a run almost always leaves the queue at once; as with Sending… (#111), a quick one shows nothing, so the message
// does not move for a line that goes away.
const QUICK_QUEUE_MS = 1_000;

/** #873: a message's run still waiting, under its bubble and out of its text; the working line says the rest. */
export function RunLabel({ agentName, since, onRemove }: Props) {
  if (!useAfter(since, QUICK_QUEUE_MS)) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs leading-normal text-muted-foreground">
      <Clock aria-hidden="true" className="size-3" />
      {agentName && <span className="font-medium">{agentName}</span>}
      <span>Queued</span>
      {onRemove && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={onRemove} className="font-medium text-primary hover:underline">
            Remove from queue
          </button>
        </>
      )}
    </p>
  );
}
