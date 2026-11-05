import type { LucideIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils.ts";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** A refused field can receive focus after the modal releases its focus scope. */
  onCloseAutoFocus?: (event: Event) => void;
  title: string;
  description: string;
  submitLabel: string;
  /** The glyph before the main action's label: the external link of "Continue to Notion" (#257). */
  submitIcon?: LucideIcon;
  /** The main button while the submission is on its way, e.g. "Sending…"; without it, the button keeps its label. */
  submittingLabel?: string;
  onSubmit: () => void;
  /** Shown above the actions while the submission is on its way, e.g. "Creating…". */
  submittingText: string;
  submitting: boolean;
  /** Something was typed: a click outside would lose it, so only Esc and Cancel close. Absent, nothing can be typed. */
  dirty?: boolean;
  /** Why the last submission failed, shown above the actions; the form keeps what was typed. */
  submitError: string | null;
  /** Small (440) for one or two fields, Medium (560) for a list with search (docs/DESIGN.md, "Tamanhos"). */
  size?: "small" | "medium";
  /** The main action waits for something to be chosen. */
  submitDisabled?: boolean;
  /** Nothing to submit (pen.dev: Add · No access, design/242-room-collections): only Close is left. */
  closeOnly?: boolean;
  /** #738: what the button beside the main action says, "Back" for a dialog over a catalog it goes back to. */
  cancelLabel?: string | undefined;
  /** Where the dialog sits, when its approved screens do not center it (design/379-tools). */
  className?: string;
  children: ReactNode;
};

/**
 * Figma: Overlay / Dialog (Kind=Form, Size=Small or Medium). The X, Cancel and Esc always close, except while submitting, when
 * they wait for the answer so nothing is created twice; a click outside closes only when nothing was typed
 * (docs/DESIGN.md, "Diálogo, Sheet, popover ou página", #109). The note of the footer sits on its own line above the
 * buttons (design/123-members).
 */
export function FormDialog({
  open,
  onClose,
  onCloseAutoFocus,
  title,
  description,
  submitLabel,
  submitIcon: SubmitIcon,
  submittingLabel,
  onSubmit,
  submittingText,
  submitting,
  dirty,
  submitError,
  size = "small",
  submitDisabled = false,
  closeOnly = false,
  cancelLabel = "Cancel",
  className,
  children,
}: Props) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!submitting) onSubmit();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogSurface
        size={size}
        onCloseAutoFocus={onCloseAutoFocus}
        onPointerDownOutside={(event) => {
          if (dirty || submitting) event.preventDefault();
        }}
        className={cn("max-h-[85dvh] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden", className)}
      >
        <form onSubmit={submit} noValidate className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-5">
          <DialogHeader className="gap-1.5 pr-8">
            <DialogTitle className="text-base leading-6 font-semibold">{title}</DialogTitle>
            <DialogDescription className="leading-normal">{description}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto">{children}</div>
          <div className="flex flex-col gap-4">
            <Separator />
            {(submitting || submitError !== null) && (
              <p
                role={submitError === null ? "status" : "alert"}
                className={cn("text-13 leading-5", submitError === null ? "text-muted-foreground" : "text-destructive")}
              >
                {submitError ?? submittingText}
              </p>
            )}
            <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
              <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
                {closeOnly ? "Close" : cancelLabel}
              </Button>
              {!closeOnly && (
                <Button type="submit" disabled={submitting || submitDisabled}>
                  {submitting ? <Spinner aria-hidden="true" /> : SubmitIcon && <SubmitIcon aria-hidden />}
                  {submitting ? (submittingLabel ?? submitLabel) : submitLabel}
                </Button>
              )}
            </DialogFooter>
          </div>
        </form>
        <DialogCloseButton disabled={submitting} />
      </DialogSurface>
    </Dialog>
  );
}
