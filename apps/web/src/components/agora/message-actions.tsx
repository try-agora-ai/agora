import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils.ts";

/**
 * #1304: one action of a message's action bar, an icon with its tip. The accessible name may say more than the tip
 * ("Copy message" for "Copy"), and always starts with it.
 */
export function MessageAction({
  label,
  tip,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label"> & { label: string; tip: string }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className={cn("rounded-full text-muted-foreground hover:text-foreground", className)}
            {...props}
          />
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
