import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";

/**
 * Conversation / Approval argument, design/380-approvals: folding never replaces or summarizes the value. Launch pack:
 * `label` is the argument's name in words; the exact name stays in its title.
 */
export function ApprovalArgument({ name, label = name, value }: { name: string; label?: string; value: unknown }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const text = typeof value === "string" ? value : JSON.stringify(value);
  // A wrapped line is about 48 characters in the approved argument column; explicit newlines count as well.
  const long = text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 48)), 0) > 5;
  return (
    <div className="flex min-w-0 gap-3">
      <dt title={name} className="w-22 shrink-0 text-xs leading-5 font-medium text-muted-foreground wrap-anywhere">
        {label}
      </dt>
      <dd className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          id={id}
          className={cn(
            "whitespace-pre-wrap text-13 leading-5 wrap-anywhere",
            long && !expanded && "max-h-25 overflow-hidden",
          )}
        >
          {text}
        </div>
        {long && (
          <Button
            variant="link"
            className="h-auto self-start p-0"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show all"}
          </Button>
        )}
      </dd>
    </div>
  );
}
