import { XIcon } from "lucide-react";
import type { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils.ts";
import { ReturningContent } from "./returning-content.tsx";

/**
 * Figma: Overlay / Dialog, the backdrop and the box every Kind shares. Built from the parts of shadcn's DialogContent
 * because its overlay takes no class, and the design's backdrop is color/scrim at 50% (ADR-0095), without blur. Small is
 * 440 px wide, Medium 560, in the base scale; the interface role every dialog reads makes them 495 and 630 (#1310,
 * docs/DESIGN.md, "Tamanhos").
 */
export function DialogSurface({
  size = "small",
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & { size?: "small" | "medium" }) {
  return (
    <DialogPortal>
      <DialogOverlay className="bg-scrim/50 supports-backdrop-filter:backdrop-blur-none" />
      <ReturningContent
        data-slot="dialog-content"
        // Figma: Agora / Feedback / Notice is the dialog's shadow, the --shadow-dialog token (#481).
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-(--spacing(8)))] -translate-x-1/2 -translate-y-1/2 gap-5 rounded-xl border border-border bg-popover p-6 text-sm text-popover-foreground shadow-dialog duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          size === "small" ? "sm:max-w-110" : "sm:max-w-140",
          className,
        )}
        {...props}
      />
    </DialogPortal>
  );
}

/**
 * The X at the top right. Ours instead of the primitive's, so it can be disabled while the action is on its way, like
 * Cancel; in the foreground color the design draws, not the ghost button's primary.
 */
export function DialogCloseButton({ disabled = false }: { disabled?: boolean }) {
  return (
    <DialogClose asChild>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        className="absolute top-5 right-5 text-foreground hover:text-foreground"
      >
        <XIcon />
        <span className="sr-only">Close</span>
      </Button>
    </DialogClose>
  );
}
