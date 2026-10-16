import { XIcon } from "lucide-react";
import { useRef } from "react";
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
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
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
};

/**
 * Figma: Overlay / Dialog (Kind=Alert, Size=Small), with State=Submitting and Submit error as pen.dev draws them for
 * the Members panel (#138). Focus starts on Cancel; a click outside never closes it; Cancel, the X and Esc close it,
 * except while the action is on its way (docs/DESIGN.md, "Ação destrutiva", #109).
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  submittingLabel,
  submittingText,
  onConfirm,
  submitting,
  submitError,
}: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
        // Figma: Agora / Feedback / Notice is the dialog's shadow; it has no CSS token yet.
        className="gap-5 rounded-xl border border-border p-6 shadow-[0_6px_24px_rgb(0_0_0/0.08)] ring-0 sm:max-w-110"
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg leading-6 font-semibold">{title}</DialogTitle>
          <DialogDescription className="leading-[21px]">{description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Separator />
          {(submitting || submitError !== null) && (
            <p
              role={submitError === null ? "status" : "alert"}
              className={cn(
                "text-[13px] leading-5",
                submitError === null ? "text-muted-foreground" : "text-destructive",
              )}
            >
              {submitError ?? submittingText}
            </p>
          )}
          <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
            <Button ref={cancel} type="button" variant="outline" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={onConfirm}
              disabled={submitting}
              // Figma: Controls / Action button, Kind=Destructive is solid, unlike shadcn's tinted variant.
              className="bg-destructive text-primary-foreground hover:bg-destructive/90"
            >
              {submitting && <Spinner aria-hidden="true" />}
              {submitting ? submittingLabel : confirmLabel}
            </Button>
          </DialogFooter>
        </div>
        {/* Our own X instead of the primitive's, so it can be disabled while the action is on its way, like Cancel. */}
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
