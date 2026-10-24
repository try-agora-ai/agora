import { Check, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils.ts";

const LOOK = {
  redone: { title: "Redone", icon: RotateCcw, mark: "bg-secondary text-foreground" },
  released: { title: "Released", icon: Check, mark: "bg-secondary text-foreground" },
  held: { title: "Held", icon: X, mark: "bg-destructive text-primary-foreground" },
};

type Props = {
  decision: keyof typeof LOOK;
  /** When the gate decided: "14:02:11". */
  time: string;
  /** Why, in words: "permissions changed", "posted to the Room". */
  reason: string;
};

/**
 * pen.dev: Agents / Gate step (Decision=Redone|Released|Held, #300), one decision of the Room Output Gate in a run's
 * detail: its mark, what it meant for the answer, when, and why. Never the answer's text.
 */
export function GateStep({ decision, time, reason }: Props) {
  const { title, icon: Icon, mark } = LOOK[decision];
  return (
    <li className="flex gap-3">
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", mark)}>
        <Icon aria-hidden className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="text-13 leading-5 font-medium">{title}</span>
          <span className="text-xs leading-normal text-muted-foreground">{time}</span>
        </span>
        <span className="text-13 leading-5 text-muted-foreground">{reason}</span>
      </span>
    </li>
  );
}
