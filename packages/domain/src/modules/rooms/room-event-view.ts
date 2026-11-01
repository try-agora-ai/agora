import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { RoomEvent } from "./room-event.ts";

/** ADR-0047: library supplies its reader; rooms never imports library back. */
export type ToolAccountLabels = (
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  toolIds: string[],
) => Promise<Map<string, string>>;

/** #757 (ADR-0082): which of `collectionIds` the person reads; library supplies it, as the labels. */
export type ReadableCollections = (tx: Tx, auth: AuthContext, collectionIds: string[]) => Promise<Set<string>>;

/**
 * #757 (ADR-0082): an agent's suspension names to each person only the Collections they read, and counts the others,
 * as the refusal of an agent's entry does (#754). Without the reader, it names none.
 */
async function suspensionViews(
  tx: Tx,
  auth: AuthContext,
  events: RoomEvent[],
  readCollections: ReadableCollections | undefined,
): Promise<RoomEvent[]> {
  const ids = events.flatMap((event) =>
    event.type === "agent.suspended" ? event.payload.collections.map((collection) => collection.collectionId) : [],
  );
  if (ids.length === 0) return events;
  const readable = readCollections ? await readCollections(tx, auth, [...new Set(ids)]) : new Set<string>();
  return events.map((event) => {
    if (event.type !== "agent.suspended") return event;
    const collections = event.payload.collections.filter((collection) => readable.has(collection.collectionId));
    const hiddenCollectionCount = event.payload.collections.length - collections.length;
    return { ...event, payload: { ...event.payload, collections, hiddenCollectionCount } };
  });
}

/** Enrich the read projection in its permission snapshot; the immutable log keeps no account label. */
export async function roomEventViews(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  stored: RoomEvent[],
  readers: { toolAccountLabels?: ToolAccountLabels | undefined; readableCollections?: ReadableCollections | undefined },
): Promise<RoomEvent[]> {
  const events = await suspensionViews(tx, auth, stored, readers.readableCollections);
  const readLabels = readers.toolAccountLabels;
  const ids = events.flatMap((event) => (event.type === "approval.requested" ? [event.payload.toolId] : []));
  if (ids.length === 0 || !readLabels) return events;
  const labels = await readLabels(tx, auth, roomId, ids);
  return events.map((event) => {
    if (event.type !== "approval.requested") return event;
    const label = labels.get(event.payload.toolId);
    return { ...event, payload: { ...event.payload, ...(label === undefined ? {} : { toolAccountName: label }) } };
  });
}
