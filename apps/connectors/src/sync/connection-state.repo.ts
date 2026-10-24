import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { connector } from "../db/schema.ts";
import type { ConnectorRow } from "./sync.repo.ts";

// #255: the only functions that write the connection state of `connector`. Each one is limited to the workspace it is
// given.

export type ReconnectReason = NonNullable<ConnectorRow["reconnectReason"]>;

/**
 * The connector needs reconnecting, for `reason`, unless an Owner reconnected it after `seen` was read: a batch that
 * read the credential before a reconnection does not undo it. `marked` when this call marked it, `already` when it
 * needed reconnecting before, `reconnected` when a reconnection came after `seen`.
 */
export async function markNeedsReconnecting(
  db: Db,
  workspaceId: string,
  connectorId: string,
  mark: { reason: ReconnectReason; seen: number; now: Date },
): Promise<"marked" | "already" | "reconnected"> {
  const key = and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId));
  const [updated] = await db
    .update(connector)
    .set({ connectionState: "needs_reconnecting", reconnectReason: mark.reason, needsReconnectingSince: mark.now })
    .where(and(key, eq(connector.reconnections, mark.seen), eq(connector.connectionState, "authorized")))
    .returning({ id: connector.id });
  if (updated) return "marked";
  const [current] = await db.select({ reconnections: connector.reconnections }).from(connector).where(key);
  return current?.reconnections === mark.seen ? "already" : "reconnected";
}

/** An Owner reconnected the Connection: its connector is authorized again, one reconnection more. */
export async function markReconnected(
  tx: Tx,
  workspaceId: string,
  connectorId: string,
): Promise<ConnectorRow | undefined> {
  const [row] = await tx
    .update(connector)
    .set({
      connectionState: "authorized",
      reconnectReason: null,
      needsReconnectingSince: null,
      reconnections: sql`${connector.reconnections} + 1`,
    })
    .where(and(eq(connector.workspaceId, workspaceId), eq(connector.id, connectorId)))
    .returning();
  return row;
}
