import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { ApiFailure, removeCollection } from "@/lib/api.ts";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

/** What the removal answered: done, refused because the Collection is in Rooms, or failed with a message. */
export type RemoveOutcome =
  | { kind: "removed" }
  | { kind: "in-use"; roomCount: number | null }
  | { kind: "failed"; message: string };

type Props = {
  /** The Collection to remove; `null` closes the dialog. */
  name: string | null;
  onClose: () => void;
  onRemove: () => Promise<RemoveOutcome>;
};

const roomsText = (count: number | null) => {
  if (count === null) return "in Rooms";
  return count === 1 ? "in 1 Room" : `in ${count} Rooms`;
};

/**
 * pen.dev: Overlay / Dialog (Kind=Alert, Size=Small) of `collections.pen`, Remove and Remove refused
 * (design/241-library-collections). A Collection linked to Rooms is not removed (#248): the dialog says in how many,
 * the remove button leaves and Cancel turns into Close. Focus starts on Cancel; a click outside never closes it.
 */
export function RemoveCollectionDialog({ name, onClose, onRemove }: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<RemoveOutcome | null>(null);

  function close() {
    setOutcome(null);
    onClose();
  }

  async function remove() {
    setSubmitting(true);
    setOutcome(null);
    const result = await onRemove();
    setSubmitting(false);
    if (result.kind === "removed") close();
    else setOutcome(result);
  }

  const inUse = outcome?.kind === "in-use" ? outcome : null;
  return (
    <Dialog open={name !== null} onOpenChange={(next) => !next && !submitting && close()}>
      <DialogSurface
        role="alertdialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg leading-6 font-semibold">{`Remove ${name ?? ""}?`}</DialogTitle>
          <DialogDescription className="leading-normal">
            {inUse === null
              ? "Nobody can use it anymore, and its access list is cleared. What it picked stays in the Connections. This can't be undone."
              : "Nobody can use it anymore, and its access list is cleared. This can't be undone."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Separator />
          {submitting && (
            <p role="status" className="text-13 leading-5 text-muted-foreground">
              {`Removing ${name ?? ""}…`}
            </p>
          )}
          {inUse !== null && (
            <p role="alert" className="text-13 leading-5 text-destructive">
              {`${name ?? ""} is ${roomsText(inUse.roomCount)}, so it wasn't removed. Take it out of these Rooms first, then try again.`}
            </p>
          )}
          {outcome?.kind === "failed" && (
            <p role="alert" className="text-13 leading-5 text-destructive">
              {outcome.message}
            </p>
          )}
          <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
            <Button ref={cancel} type="button" variant="outline" onClick={close} disabled={submitting}>
              {inUse === null ? "Cancel" : "Close"}
            </Button>
            {inUse === null && (
              <Button
                type="button"
                onClick={() => void remove()}
                disabled={submitting}
                // Figma: Controls / Action button, Kind=Destructive is solid, unlike shadcn's tinted variant.
                className="bg-destructive text-primary-foreground hover:bg-destructive/90"
              >
                {submitting && <Spinner aria-hidden="true" />}
                {submitting ? "Removing…" : "Remove collection"}
              </Button>
            )}
          </DialogFooter>
        </div>
        <DialogCloseButton disabled={submitting} />
      </DialogSurface>
    </Dialog>
  );
}

/** The answer of `removeCollection` as the dialog shows it; `null` when the session ended and the page goes. */
export function outcomeOf(
  result: Awaited<ReturnType<typeof removeCollection>>,
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
): RemoveOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") return { kind: "in-use", roomCount: result.roomCount };
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}
