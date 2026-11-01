import { useState } from "react";
import type { ApiFailure, removeCollection, removeLibraryFile } from "@/lib/api.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";

/** What a removal answered: done, refused because the object is in use (with why), or failed with a message. */
export type RemoveOutcome =
  | { kind: "removed" }
  | { kind: "in-use"; refusal: string }
  | { kind: "failed"; message: string };

type Target = "collection" | "file" | "connection";

type Props = {
  target: Target;
  /** Its name; `null` closes the dialog. */
  name: string | null;
  onClose: () => void;
  onRemove: () => Promise<RemoveOutcome>;
};

/** The consequence of removing each, and once the removal was refused, when it reads differently. */
const DESCRIPTIONS: Record<Target, { ask: string; refused?: string }> = {
  collection: {
    ask: "Nobody can use it anymore, and its access list is cleared. What it picked stays in the Connections. This can't be undone.",
    refused: "Nobody can use it anymore, and its access list is cleared. This can't be undone.",
  },
  file: { ask: "Agents stop finding it, and their citations of it show it as deleted. This can't be undone." },
  connection: {
    ask: "Its sync stops, agents stop finding what it synced, and their citations of it show it as deleted. This can't be undone.",
  },
};

/**
 * pen.dev: Remove and Remove refused of `collections.pen` (design/241-library-collections), for a Collection (#248), a
 * file or a Connection (#316), through the one Alert of the app (#483): what is in use is not removed, and the dialog
 * says why, without the action.
 */
export function RemoveDialog({ target, name, onClose, onRemove }: Props) {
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

  const refusal = outcome?.kind === "in-use" ? outcome.refusal : null;
  const { ask, refused = ask } = DESCRIPTIONS[target];
  return (
    <ConfirmDialog
      open={name !== null}
      onClose={close}
      title={`Remove ${name ?? ""}?`}
      description={refusal === null ? ask : refused}
      confirmLabel="Remove"
      submittingLabel="Removing…"
      submittingText={`Removing ${name ?? ""}…`}
      onConfirm={() => void remove()}
      submitting={submitting}
      submitError={outcome?.kind === "failed" ? outcome.message : null}
      refusal={refusal}
    />
  );
}

type Failure = (failure: Exclude<ApiFailure, "unauthenticated">) => string;

const counted = (count: number | null, noun: string) => {
  if (count === null) return `${noun}s`;
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
};

/** The answer of `removeCollection` as the dialog shows it; `null` when the session ended and the page goes. */
export function collectionOutcomeOf(
  result: Awaited<ReturnType<typeof removeCollection>>,
  name: string,
  failureText: Failure,
): RemoveOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") {
    const rooms = result.roomCount === null ? "in Rooms" : `in ${counted(result.roomCount, "Room")}`;
    return {
      kind: "in-use",
      refusal: `${name} is ${rooms}, so it wasn't removed. Take it out of these Rooms first, then try again.`,
    };
  }
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}

/**
 * The answer of removing a file or a Connection as the dialog shows it; `null` when the session ended and the page
 * goes. #316: "feeds 2 Collections used in 3 Rooms (…) Take those Collections out of the Rooms first".
 */
export function sourceOutcomeOf(
  result: Awaited<ReturnType<typeof removeLibraryFile>>,
  name: string,
  failureText: Failure,
): RemoveOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") {
    const collections = result.collectionCount === 1 ? "that Collection" : "those Collections";
    const rooms = result.roomCount === 1 ? "the Room" : "the Rooms";
    return {
      kind: "in-use",
      refusal: `${name} feeds ${counted(result.collectionCount, "Collection")} used in ${counted(result.roomCount, "Room")}, so it wasn't removed. Take ${collections} out of ${rooms} first, then try again.`,
    };
  }
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}
