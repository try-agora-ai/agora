import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

type Props = {
  /** What it refreshes ("Refresh access"): the accessible name and the tooltip. */
  label: string;
  /** A read is under way: the icon shows it and a click does nothing. */
  pending: boolean;
  onRefresh: () => void;
};

/**
 * #887: the one icon button for reading again what a screen shows. A way out of a failure stays as text ("Try again").
 */
export function RefreshButton({ label, pending, onRefresh }: Props) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* aria-disabled, not disabled: a disabled button drops the focus and the tooltip during the load (#887). */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-busy={pending || undefined}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) onRefresh();
            }}
            className="relative text-muted-foreground after:absolute after:-inset-2.25 hover:text-foreground aria-disabled:cursor-progress! aria-disabled:opacity-50"
          >
            <RefreshCw aria-hidden className={pending ? "motion-safe:animate-spin" : undefined} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
