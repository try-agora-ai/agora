import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "@/lib/utils.ts";

type Destination = { href: string; open: () => void };

type Props = {
  durationMs: number;
  /** What the run did, one line each: the actions it asked for, the sources it cites, how many steps. */
  steps: string[];
  /** #666: the run in Runs, only for who sees Runs, the Owners. */
  seeRun?: Destination | undefined;
};

/** Dust: "Completed in 24 sec"; here "Completed in 12 s", and "1 min 12 s" past a minute. */
function completedText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `Completed in ${seconds} s`;
  const rest = seconds % 60;
  return `Completed in ${Math.floor(seconds / 60)} min${rest === 0 ? "" : ` ${rest} s`}`;
}

/**
 * #666, as Dust has it (journeys/dust/05): under an agent's reply's name, how long its run took, which opens its steps:
 * what it did that the Room may see, never what a Tool answered nor why a run failed (ADR-0040).
 */
export function RunSteps({ durationMs, steps, seeRun }: Props) {
  const [open, setOpen] = useState(false);
  const stepsId = useId();
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        // #687: the list it shows, only while it is there.
        aria-controls={open ? stepsId : undefined}
        onClick={() => setOpen((current) => !current)}
        className="flex items-center gap-0.5 self-start rounded-sm text-xs leading-normal text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {completedText(durationMs)}
        <ChevronRight aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="flex flex-col gap-1 border-l border-border pl-3">
          <ul
            id={stepsId}
            aria-label="Steps"
            className="flex flex-col gap-0.5 text-xs leading-normal text-muted-foreground"
          >
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
          {seeRun && (
            <a
              href={seeRun.href}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                seeRun.open();
              }}
              className="self-start text-xs leading-normal font-medium text-primary hover:underline"
            >
              See the run in Runs
            </a>
          )}
        </div>
      )}
    </div>
  );
}
