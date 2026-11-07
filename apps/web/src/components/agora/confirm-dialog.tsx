import { type ReactNode, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

type Props = {
  open: boolean;
  className?: string;
  onClose: () => void;
  /** A question that names the object: "Remove Bea from this Room?". */
  title: string;
  /** The consequence of confirming. */
  description: string;
  /** The verb of the destructive action: "Remove", "Leave". */
  confirmLabel: string;
  /** The button while the action is on its way: "Removing…". */
  submittingLabel: string;
  /** What is on its way, above the buttons: "Removing Bea Souza…". */
  submittingText: string;
  onConfirm: () => void;
  submitting: boolean;
  /** Why the last attempt failed, next to the actions; the action stays available to try again. */
  submitError: string | null;
  /**
   * #483: why the action was refused because the object is in use ("… is in 2 Rooms, so it wasn't removed."): said in
   * place of an error, the action leaves and Cancel turns into Close, as pen.dev's Remove refused draws it.
   */
  refusal?: string | null;
  /** #961: what confirming takes, read before it can be confirmed (the removal of a group's impact). */
  children?: ReactNode;
  /** The action waits for something, such as that reading. */
  confirmDisabled?: boolean;
};

/**
 * Figma: Overlay / Dialog (Kind=Alert, Size=Small), with State=Submitting and Submit error as pen.dev draws them for
 * the Members panel (#138). Focus starts on Cancel; a click outside never closes it; Cancel, the X and Esc close it,
 * except while the action is on its way (docs/DESIGN.md, "Ação destrutiva", #109). A refusal because the object is in
 * use takes the action away (#483).
 */
export function ConfirmDialog({
  open,
  className,
  onClose,
  title,
  description,
  confirmLabel,
  submittingLabel,
  submittingText,
  onConfirm,
  submitting,
  submitError,
  refusal = null,
  children,
  confirmDisabled = false,
}: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogSurface
        className={className}
        role="alertdialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="min-w-0 text-base leading-6 font-semibold wrap-anywhere">{title}</DialogTitle>
          <DialogDescription className="leading-normal">{description}</DialogDescription>
        </DialogHeader>
        {children}
        <div className="flex flex-col gap-4">
          <Separator />
          {/* A new attempt replaces the error of the last one: while submitting, only the action on its way shows. */}
          {submitting ? (
            <p role="status" className="text-13 leading-5 text-muted-foreground">
              {submittingText}
            </p>
          ) : (
            (refusal ?? submitError) !== null && (
              <p role="alert" className="text-13 leading-5 text-destructive">
                {refusal ?? submitError}
              </p>
            )
          )}
          <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
            <Button ref={cancel} type="button" variant="outline" onClick={onClose} disabled={submitting}>
              {refusal === null ? "Cancel" : "Close"}
            </Button>
            {refusal === null && (
              <Button
                type="button"
                onClick={onConfirm}
                disabled={submitting || confirmDisabled}
                // Figma: Controls / Action button, Kind=Destructive is solid, unlike shadcn's tinted variant. The only
                // destructive action of the app's Alerts (#483).
                className="bg-destructive text-primary-foreground hover:bg-destructive/90"
              >
                {submitting && <Spinner aria-hidden="true" />}
                {submitting ? submittingLabel : confirmLabel}
              </Button>
            )}
          </DialogFooter>
        </div>
        <DialogCloseButton disabled={submitting} />
      </DialogSurface>
    </Dialog>
  );
}
