import { and, asc, desc, eq, gt, notExists, sql } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import { workspace } from "../identity/index.ts";
import { storageSnapshot } from "./storage.schema.ts";

// The only functions that touch `storage_snapshot`.

/** How many workspaces one run of the snapshot sweep takes. */
export const SNAPSHOT_PAGE = 100;

/**
 * #1319: the workspaces after `after`, by id, that have no snapshot of `day`. Crosses workspaces on purpose: the sweep
 * measures each of them, and each measure is then written in its own workspace.
 */
export async function dangerouslyListWorkspacesWithoutSnapshot(db: Db, day: string, after: string | undefined) {
  const rows = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        after === undefined ? undefined : gt(workspace.id, after),
        notExists(
          db
            .select({ one: sql`1` })
            .from(storageSnapshot)
            .where(and(eq(storageSnapshot.workspaceId, workspace.id), eq(storageSnapshot.day, day))),
        ),
      ),
    )
    .orderBy(asc(workspace.id))
    .limit(SNAPSHOT_PAGE);
  return rows.map((row) => row.id);
}

/** Writes the day's snapshot; one already written that day stays as it was. Returns whether this one was written. */
export async function insertSnapshot(
  db: Db,
  auth: WorkspaceScope,
  row: Omit<typeof storageSnapshot.$inferInsert, "workspaceId">,
): Promise<boolean> {
  const written = await db
    .insert(storageSnapshot)
    .values({ ...row, workspaceId: auth.workspaceId })
    .onConflictDoNothing({ target: [storageSnapshot.workspaceId, storageSnapshot.day] })
    .returning({ id: storageSnapshot.id });
  return written.length > 0;
}

/** The workspace's latest snapshot, or undefined before the first. */
export async function findLatestSnapshot(db: Db, auth: WorkspaceScope) {
  const [row] = await db
    .select()
    .from(storageSnapshot)
    .where(inWorkspace(storageSnapshot.workspaceId, auth))
    .orderBy(desc(storageSnapshot.day))
    .limit(1);
  return row;
}
