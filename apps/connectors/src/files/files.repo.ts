import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { documentUpsert, uploadedFile } from "../db/schema.ts";

// The only functions that touch `uploaded_file`. Each one is limited to the workspace it is given.

export async function insertFile(tx: Tx, row: typeof uploadedFile.$inferInsert): Promise<void> {
  await tx.insert(uploadedFile).values(row);
}

/** A file the Core gave no text of (#249): recorded failed, without an upsert. */
export async function insertFailedFile(
  db: Db,
  row: Omit<typeof uploadedFile.$inferInsert, "upsertId"> & { extractionFailureCode: string },
): Promise<void> {
  await db.insert(uploadedFile).values(row);
}

/**
 * The files of a Connection, the newest first, each with how its upsert stands; with `fileIds` (#298), only those among
 * them.
 */
export async function findFilesOfConnection(
  db: Db,
  workspaceId: string,
  connectionId: string,
  fileIds?: string[] | undefined,
) {
  return (
    db
      .select({
        id: uploadedFile.id,
        name: uploadedFile.name,
        kind: uploadedFile.kind,
        sizeBytes: uploadedFile.sizeBytes,
        uploadedBy: uploadedFile.uploadedBy,
        createdAt: uploadedFile.createdAt,
        textCut: uploadedFile.textCut,
        extractionFailureCode: uploadedFile.extractionFailureCode,
        status: documentUpsert.status,
        textBytes: documentUpsert.textBytes,
        failureCode: documentUpsert.failureCode,
      })
      .from(uploadedFile)
      // A file that failed its extraction has no upsert (#249).
      .leftJoin(
        documentUpsert,
        and(eq(documentUpsert.id, uploadedFile.upsertId), eq(documentUpsert.workspaceId, uploadedFile.workspaceId)),
      )
      .where(
        and(
          eq(uploadedFile.workspaceId, workspaceId),
          eq(uploadedFile.connectionId, connectionId),
          eq(uploadedFile.status, "active"),
          fileIds === undefined ? undefined : inArray(uploadedFile.id, fileIds),
        ),
      )
      .orderBy(desc(uploadedFile.createdAt), desc(uploadedFile.id))
  );
}

/** #250: where the file `fileId` of the workspace is kept; undefined when the workspace has no such file. */
export async function findFileBlobKey(db: Db, workspaceId: string, fileId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ blobKey: uploadedFile.blobKey })
    .from(uploadedFile)
    .where(
      and(eq(uploadedFile.workspaceId, workspaceId), eq(uploadedFile.id, fileId), eq(uploadedFile.status, "active")),
    )
    .limit(1);
  return row?.blobKey;
}

/** #316: the data source of the file `fileId` of the workspace, removed or not; undefined when it has no such file. */
export async function findFileDataSource(db: Db, workspaceId: string, fileId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ dataSourceId: uploadedFile.dataSourceId })
    .from(uploadedFile)
    .where(and(eq(uploadedFile.workspaceId, workspaceId), eq(uploadedFile.id, fileId)))
    .limit(1);
  return row?.dataSourceId;
}

/**
 * #316: marks the file removed, or every active file of the Connection without `fileId`; the rows stay (ADR-0024).
 * Returns how many this call marked.
 */
export async function markFilesRemoved(
  db: Db | Tx,
  workspaceId: string,
  target: { fileId: string } | { connectionId: string },
  now: Date,
): Promise<number> {
  const marked = await db
    .update(uploadedFile)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        eq(uploadedFile.workspaceId, workspaceId),
        "fileId" in target ? eq(uploadedFile.id, target.fileId) : eq(uploadedFile.connectionId, target.connectionId),
        eq(uploadedFile.status, "active"),
      ),
    )
    .returning({ id: uploadedFile.id });
  return marked.length;
}
