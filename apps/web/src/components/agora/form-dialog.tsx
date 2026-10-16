import { XIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils.ts";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  submitLabel: string;
  onSubmit: () => void;
  /** Shown next to the actions while the submission is on its way, e.g. "Creating…". */
  submittingText: string;
  submitting: boolean;
  /** Something was typed: a click outside would lose it, so only Esc and Cancel close. */
  dirty: boolean;
  /** Why the last submission failed, shown next to the actions; the form keeps what was typed. */
  submitError: string | null;
  /** Small (440) for one or two fields, Medium (560) for a list with search (docs/DESIGN.md, "Tamanhos"). */
  size?: "small" | "medium";
  /** The main action waits for something to be chosen. */
  submitDisabled?: boolean;
  children: ReactNode;
};

/**
 * Figma: Overlay / Dialog (Kind=Form, Size=Small or Medium). The X, Cancel and Esc always close, except while submitting, when
 * they wait for the answer so nothing is created twice; a click outside closes only when nothing was typed
 * (docs/DESIGN.md, "Diálogo, Sheet, popover ou página", #109).
 */
export function FormDialog({
  open,
  onClose,
  title,
  description,
  submitLabel,
  onSubmit,
  submittingText,
  submitting,
  dirty,
  submitError,
  size = "small",
  submitDisabled = false,
  children,
}: Props) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!submitting) onSubmit();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogContent
        showCloseButton={false}
        onPointerDownOutside={(event) => {
          if (dirty || submitting) event.preventDefault();
        }}
        // Figma: Agora / Feedback / Notice is the dialog's shadow; it has no CSS token yet.
        className={cn(
          "gap-0 rounded-xl border border-border p-6 shadow-[0_6px_24px_rgb(0_0_0/0.08)] ring-0",
          size === "small" ? "sm:max-w-110" : "sm:max-w-140",
        )}
      >
        <form onSubmit={submit} noValidate className="flex flex-col gap-5">
          <DialogHeader className="pr-8">
            <DialogTitle className="text-lg leading-6 font-semibold">{title}</DialogTitle>
            <DialogDescription className="leading-[21px]">{description}</DialogDescription>
          </DialogHeader>
          {children}
          <div className="flex flex-col gap-4">
            <Separator />
            <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
              {(submitting || submitError !== null) && (
                <p
                  role={submitError === null ? "status" : "alert"}
                  className={cn("flex-1 text-xs", submitError === null ? "text-muted-foreground" : "text-destructive")}
                >
                  {submitError ?? submittingText}
                </p>
              )}
              <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || submitDisabled}>
                {submitLabel}
              </Button>
            </DialogFooter>
          </div>
        </form>
        {/* Our own X instead of the primitive's, so it can be disabled while submitting, like Cancel. */}
        <DialogClose asChild>
          <Button variant="ghost" size="icon-sm" disabled={submitting} className="absolute top-5 right-5">
            <XIcon />
            <span className="sr-only">Close</span>
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
