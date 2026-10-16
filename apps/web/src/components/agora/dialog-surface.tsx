import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils.ts";

/**
 * Figma: Overlay / Dialog, the backdrop and the box every Kind shares. Built from the parts of shadcn's DialogContent
 * because its overlay takes no class, and the design's backdrop is color/foreground at 50%, without blur. Small is
 * 440 px wide, Medium 560 (docs/DESIGN.md, "Tamanhos").
 */
export function DialogSurface({
  size = "small",
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & { size?: "small" | "medium" }) {
  return (
    <DialogPortal>
      <DialogOverlay className="bg-foreground/50 supports-backdrop-filter:backdrop-blur-none" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        // Figma: Agora / Feedback / Notice is the dialog's shadow; it has no CSS token yet.
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-5 rounded-xl border border-border bg-popover p-6 text-sm text-popover-foreground shadow-[0_6px_24px_rgb(0_0_0/0.08)] duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          size === "small" ? "sm:max-w-110" : "sm:max-w-140",
          className,
        )}
        {...props}
      />
    </DialogPortal>
  );
}
