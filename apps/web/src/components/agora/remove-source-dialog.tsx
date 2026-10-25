import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { ApiFailure, removeLibraryFile } from "@/lib/api.ts";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

/** What the removal answered: done, refused because Rooms use it, or failed with a message. */
export type RemoveSourceOutcome =
  | { kind: "removed" }
  | { kind: "in-use"; roomCount: number | null; collectionCount: number | null }
  | { kind: "failed"; message: string };

type Props = {
  /** What is removed: a file sent, or a whole Connection. */
  target: "file" | "connection";
  /** Its name; `null` closes the dialog. */
  name: string | null;
  onClose: () => void;
  onRemove: () => Promise<RemoveSourceOutcome>;
};

const DESCRIPTIONS = {
  file: "Agents stop finding it, and their citations of it show it as deleted. This can't be undone.",
  connection:
    "Its sync stops, agents stop finding what it synced, and their citations of it show it as deleted. This can't be undone.",
} as const;

const counted = (count: number | null, noun: string) => {
  if (count === null) return `${noun}s`;
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
};

/** #316: "feeds 2 Collections used in 3 Rooms (…) Take those Collections out of the Rooms first". */
function inUseText(name: string, inUse: { roomCount: number | null; collectionCount: number | null }) {
  const collections = inUse.collectionCount === 1 ? "that Collection" : "those Collections";
  const rooms = inUse.roomCount === 1 ? "the Room" : "the Rooms";
  return `${name} feeds ${counted(inUse.collectionCount, "Collection")} used in ${counted(inUse.roomCount, "Room")}, so it wasn't removed. Take ${collections} out of ${rooms} first, then try again.`;
}

/**
 * #316: the Remove and Remove refused of `collections.pen` (design/241-library-collections), on Overlay / Dialog
 * (Kind=Alert, Size=Small), for a file or a Connection. What feeds a Collection linked to a Room is not removed: the
 * dialog says how many Collections and Rooms use it, the remove button leaves and Cancel turns into Close. Focus starts
 * on Cancel; a click outside never closes it.
 */
export function RemoveSourceDialog({ target, name, onClose, onRemove }: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<RemoveSourceOutcome | null>(null);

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
          <DialogDescription className="leading-normal">{DESCRIPTIONS[target]}</DialogDescription>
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
              {inUseText(name ?? "", inUse)}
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
                {submitting ? "Removing…" : target === "file" ? "Remove file" : "Remove connection"}
              </Button>
            )}
          </DialogFooter>
        </div>
        <DialogCloseButton disabled={submitting} />
      </DialogSurface>
    </Dialog>
  );
}

/** The answer of a removal as the dialog shows it; `null` when the session ended and the page goes. */
export function removalOutcomeOf(
  result: Awaited<ReturnType<typeof removeLibraryFile>>,
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string,
): RemoveSourceOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") {
    return { kind: "in-use", roomCount: result.roomCount, collectionCount: result.collectionCount };
  }
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}
