import { and, eq, isNull, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { connection } from "./library.schema.ts";

// The only functions that touch `connection`. Each one is limited to the caller's workspace.

/** A Connection of the workspace; `dataSourceId` is null until the Core created its data source. */
export type ConnectionRecord = { id: string; name: string; dataSourceId: string | null };

const columns = { id: connection.id, name: connection.name, dataSourceId: connection.dataSourceId };
const isActiveFiles = and(eq(connection.kind, "files"), eq(connection.status, "active"));

/** The active Connection of the files of the caller's workspace, if one was created. */
export async function findFilesConnection(db: Db | Tx, auth: AuthContext): Promise<ConnectionRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(connection)
    .where(and(inWorkspace(connection.workspaceId, auth), isActiveFiles))
    .limit(1);
  return row;
}

/**
 * Inserts the Connection of the files unless the workspace has one: the unique index decides between two callers at
 * the same time, and the one that loses inserts nothing.
 */
export async function insertFilesConnectionIfMissing(
  tx: Tx,
  auth: AuthContext,
  row: { id: string; name: string; now: Date },
): Promise<void> {
  await tx
    .insert(connection)
    .values({
      id: row.id,
      workspaceId: auth.workspaceId,
      kind: "files",
      name: row.name,
      createdAt: row.now,
      status: "active",
    })
    .onConflictDoNothing({
      target: connection.workspaceId,
      where: sql`${connection.kind} = 'files' and ${connection.status} = 'active'`,
    });
}

/** Records the Core's data source of the Connection, once: the Core gives the same one to every caller. */
export async function setConnectionDataSource(
  db: Db | Tx,
  auth: AuthContext,
  connectionId: string,
  dataSourceId: string,
): Promise<void> {
  await db
    .update(connection)
    .set({ dataSourceId })
    .where(
      and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), isNull(connection.dataSourceId)),
    );
}
