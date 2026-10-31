import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Props = Omit<ComponentProps<typeof Button>, "aria-label" | "children"> & {
  /** The action's accessible name, shown in its tooltip. */
  label: string;
  children: ReactNode;
};

/**
 * Prototype: the IconButton of the composer's actions bar (#709). An icon-only action under the text, named for screen
 * readers and in a tooltip on hover or keyboard focus.
 */
export function ComposerAction({ label, children, ...props }: Props) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-destructive aria-pressed:hover:text-destructive"
          aria-label={label}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
