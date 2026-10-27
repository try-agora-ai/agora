import type { ComponentProps } from "react";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils.ts";
import { ReturningContent } from "./returning-content.tsx";

/**
 * The backdrop and the panel from the right of the Sheets (AgentProfile, RunDetail), inside shadcn's Sheet. Built from
 * its parts because its overlay takes no class, and the design's backdrop is color/foreground at 50%, as in
 * DialogSurface. The width comes from each Sheet: 400 for the agent's profile, 560 for a run's detail.
 */
export function SheetSurface({ className, ...props }: ComponentProps<typeof ReturningContent>) {
  return (
    <DialogPortal>
      <DialogOverlay className="bg-foreground/50 supports-backdrop-filter:backdrop-blur-none" />
      <ReturningContent
        data-slot="sheet-content"
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col gap-6 border-l bg-background p-6 text-sm outline-none duration-200 data-open:animate-in data-open:slide-in-from-right-10 data-closed:animate-out data-closed:slide-out-to-right-10",
          className,
        )}
        {...props}
      />
    </DialogPortal>
  );
}
