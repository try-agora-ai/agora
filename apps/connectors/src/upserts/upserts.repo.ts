import { and, desc, eq } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { documentUpsert } from "../db/schema.ts";

// The only functions that touch `document_upsert`. Each one is limited to the workspace it is given.

export type UpsertRow = typeof documentUpsert.$inferSelect;

export async function insertUpsert(db: Db | Tx, row: typeof documentUpsert.$inferInsert): Promise<void> {
  await db.insert(documentUpsert).values(row);
}

export async function findUpsert(db: Db, workspaceId: string, upsertId: string): Promise<UpsertRow | undefined> {
  const [row] = await db
    .select()
    .from(documentUpsert)
    .where(and(eq(documentUpsert.workspaceId, workspaceId), eq(documentUpsert.id, upsertId)));
  return row;
}

/** The last upsert of a document: what the queue knows of how it reached the Core. */
export async function findLatestUpsertOfDocument(
  db: Db,
  workspaceId: string,
  document: { dataSourceId: string; documentId: string },
): Promise<UpsertRow | undefined> {
  const [row] = await db
    .select()
    .from(documentUpsert)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.dataSourceId, document.dataSourceId),
        eq(documentUpsert.documentId, document.documentId),
      ),
    )
    .orderBy(desc(documentUpsert.createdAt), desc(documentUpsert.id))
    .limit(1);
  return row;
}

/** The attempt now under way, while the upsert is still queued; one already finished keeps its count. */
export async function recordAttempt(db: Db, workspaceId: string, upsertId: string, attempt: number): Promise<void> {
  await db
    .update(documentUpsert)
    .set({ attempts: attempt })
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.id, upsertId),
        eq(documentUpsert.status, "queued"),
      ),
    );
}

/**
 * Moves a queued upsert to its end, once: a second call (an activity retried after it wrote) changes nothing and
 * returns undefined.
 */
export async function finishUpsert(
  db: Db,
  workspaceId: string,
  upsertId: string,
  end:
    | { status: "indexed" | "truncated"; textBytes: number; attempts: number; finishedAt: Date }
    | { status: "failed"; failureCode: string; finishedAt: Date },
): Promise<UpsertRow | undefined> {
  const [row] = await db
    .update(documentUpsert)
    .set(end)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.id, upsertId),
        eq(documentUpsert.status, "queued"),
      ),
    )
    .returning();
  return row;
}

/**
 * #254: whether a document of the data source is still on its way to the Core. Its upsert could land after a removal
 * and bring it back, so a removal waits for it.
 */
export async function hasQueuedUpsertOf(
  db: Db | Tx,
  workspaceId: string,
  document: { dataSourceId: string; documentId: string },
): Promise<boolean> {
  const rows = await db
    .select({ id: documentUpsert.id })
    .from(documentUpsert)
    .where(
      and(
        eq(documentUpsert.workspaceId, workspaceId),
        eq(documentUpsert.dataSourceId, document.dataSourceId),
        eq(documentUpsert.documentId, document.documentId),
        eq(documentUpsert.status, "queued"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
