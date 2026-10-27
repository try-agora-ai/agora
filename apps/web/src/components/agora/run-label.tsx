import { Clock, Hourglass, LoaderCircle, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";

type Props = {
  state: "queued" | "working" | "waiting" | "awaiting_approval";
  waitingFor?: string | undefined;
  onAction?: (() => void) | undefined;
};

/** design/381: Conversation / Run label, beside the agent's mention until its run ends. */
export function RunLabel({ state, waitingFor, onAction }: Props) {
  const Icon = { queued: Clock, working: LoaderCircle, waiting: Hourglass, awaiting_approval: ShieldAlert }[state];
  const label = {
    queued: "Queued",
    working: "Working",
    waiting: `Waiting for @${waitingFor}`,
    awaiting_approval: "Awaiting approval",
  }[state];
  return (
    <Badge
      variant="outline"
      className="mx-1 inline-flex h-5.5 gap-1 rounded-full bg-background px-2 align-middle text-xs leading-normal font-medium text-muted-foreground [&>svg]:size-3!"
    >
      <Icon aria-hidden />
      <span>{label}</span>
      {onAction && (
        <>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={onAction}
            className="font-medium text-primary hover:underline focus-visible:outline-ring"
          >
            {state === "queued" ? "Remove from queue" : "Stop"}
          </button>
        </>
      )}
    </Badge>
  );
}
