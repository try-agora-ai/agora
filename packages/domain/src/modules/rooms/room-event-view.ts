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

/** Enrich the read projection in its permission snapshot; the immutable log keeps no account label. */
export async function roomEventViews(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  events: RoomEvent[],
  readLabels: ToolAccountLabels | undefined,
): Promise<RoomEvent[]> {
  const ids = events.flatMap((event) => (event.type === "approval.requested" ? [event.payload.toolId] : []));
  if (ids.length === 0 || !readLabels) return events;
  const labels = await readLabels(tx, auth, roomId, ids);
  return events.map((event) => {
    if (event.type !== "approval.requested") return event;
    const label = labels.get(event.payload.toolId);
    return { ...event, payload: { ...event.payload, ...(label === undefined ? {} : { toolAccountName: label }) } };
  });
}
