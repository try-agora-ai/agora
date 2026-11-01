import { useState } from "react";
import type { ApiFailure, removeCollection, removeLibraryFile } from "@/lib/api.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";

/**
 * What a removal answered: done, refused because Rooms use it (through how many Collections, for a file or a
 * Connection), or failed with a message.
 */
export type RemoveOutcome =
  | { kind: "removed" }
  | { kind: "in-use"; roomCount: number | null; collectionCount: number | null; agentCount?: number | null }
  | { kind: "failed"; message: string };

type Target = "collection" | "file" | "connection";
type InUse = Extract<RemoveOutcome, { kind: "in-use" }>;

type Props = {
  target: Target;
  /** Its name; `null` closes the dialog. */
  name: string | null;
  onClose: () => void;
  onRemove: () => Promise<RemoveOutcome>;
};

const counted = (count: number | null, noun: string) => {
  if (count === null) return `${noun}s`;
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
};

/**
 * #248: "is in 2 Rooms (…) Take it out of these Rooms first"; #754: "is known by 2 agents", when agents know it, and
 * both when both hold it.
 */
function collectionRefusal(name: string, { roomCount, agentCount = null }: InUse) {
  if (agentCount === null) {
    return `${name} is in ${counted(roomCount, "Room")}, so it wasn't removed. Take it out of these Rooms first, then try again.`;
  }
  const known = `known by ${counted(agentCount, "agent")}`;
  if (roomCount === null) {
    return `${name} is ${known}, so it wasn't removed. Take it out of what ${agentCount === 1 ? "it knows" : "they know"} first, then try again.`;
  }
  const rooms = roomCount === 1 ? "the Room" : "the Rooms";
  const agents = agentCount === 1 ? "the agent knows" : "the agents know";
  return `${name} is in ${counted(roomCount, "Room")} and ${known}, so it wasn't removed. Take it out of ${rooms} and of what ${agents} first, then try again.`;
}

/** #316: "feeds 2 Collections used in 3 Rooms (…) Take those Collections out of the Rooms first". */
function sourceRefusal(name: string, { roomCount, collectionCount }: InUse) {
  const collections = collectionCount === 1 ? "that Collection" : "those Collections";
  const rooms = roomCount === 1 ? "the Room" : "the Rooms";
  return `${name} feeds ${counted(collectionCount, "Collection")} used in ${counted(roomCount, "Room")}, so it wasn't removed. Take ${collections} out of ${rooms} first, then try again.`;
}

/** The consequence of removing each, once the removal was refused when it reads differently, and why it was. */
const TARGETS: Record<Target, { ask: string; refused?: string; refusal: (name: string, inUse: InUse) => string }> = {
  collection: {
    ask: "Nobody can use it anymore, and its access list is cleared. What it picked stays in the Connections. This can't be undone.",
    refused: "Nobody can use it anymore, and its access list is cleared. This can't be undone.",
    refusal: collectionRefusal,
  },
  file: {
    ask: "Agents stop finding it, and their citations of it show it as deleted. This can't be undone.",
    refusal: sourceRefusal,
  },
  connection: {
    ask: "Its sync stops, agents stop finding what it synced, and their citations of it show it as deleted. This can't be undone.",
    refusal: sourceRefusal,
  },
};

/**
 * pen.dev: Remove and Remove refused of `collections.pen` (design/241-library-collections), for a Collection (#248), a
 * file or a Connection (#316), through the one Alert of the app (#483): what Rooms use is not removed, and the dialog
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
    // While it is on its way the Alert shows only that; the answer replaces the last one.
    setSubmitting(true);
    const result = await onRemove();
    setSubmitting(false);
    if (result.kind === "removed") close();
    else setOutcome(result);
  }

  // The texts show only while the dialog is open, so with a name.
  const shown = `${name}`;
  const { ask, refused = ask, refusal } = TARGETS[target];
  const inUse = outcome?.kind === "in-use" ? outcome : null;
  return (
    <ConfirmDialog
      open={name !== null}
      onClose={close}
      title={`Remove ${shown}?`}
      description={inUse === null ? ask : refused}
      confirmLabel="Remove"
      submittingLabel="Removing…"
      submittingText={`Removing ${shown}…`}
      onConfirm={() => void remove()}
      submitting={submitting}
      submitError={outcome?.kind === "failed" ? outcome.message : null}
      refusal={inUse && refusal(shown, inUse)}
    />
  );
}

type Failure = (failure: Exclude<ApiFailure, "unauthenticated">) => string;

/** The answer of `removeCollection` as the dialog shows it; `null` when the session ended and the page goes. */
export function collectionOutcomeOf(
  result: Awaited<ReturnType<typeof removeCollection>>,
  failureText: Failure,
): RemoveOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") {
    return { kind: "in-use", roomCount: result.roomCount, collectionCount: null, agentCount: result.agentCount };
  }
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}

/** The answer of removing a file or a Connection as the dialog shows it; `null` when the session ended. */
export function sourceOutcomeOf(
  result: Awaited<ReturnType<typeof removeLibraryFile>>,
  failureText: Failure,
): RemoveOutcome | null {
  if (result.ok) return { kind: "removed" };
  if (result.failure === "in_use") {
    return { kind: "in-use", roomCount: result.roomCount, collectionCount: result.collectionCount };
  }
  if (result.failure === "refused") return { kind: "failed", message: result.message };
  if (result.failure === "unauthenticated") return null;
  return { kind: "failed", message: failureText(result.failure) };
}
