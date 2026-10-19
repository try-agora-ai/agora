import { and, desc, eq } from "drizzle-orm";
import type { Db, Tx } from "../db/db.ts";
import { documentUpsert, uploadedFile } from "../db/schema.ts";

// The only functions that touch `uploaded_file`. Each one is limited to the workspace it is given.

export async function insertFile(tx: Tx, row: typeof uploadedFile.$inferInsert): Promise<void> {
  await tx.insert(uploadedFile).values(row);
}

/** The files of a Connection, the newest first, each with how its upsert stands. */
export async function findFilesOfConnection(db: Db, workspaceId: string, connectionId: string) {
  return db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      kind: uploadedFile.kind,
      sizeBytes: uploadedFile.sizeBytes,
      createdAt: uploadedFile.createdAt,
      textCut: uploadedFile.textCut,
      status: documentUpsert.status,
      textBytes: documentUpsert.textBytes,
      failureCode: documentUpsert.failureCode,
    })
    .from(uploadedFile)
    .innerJoin(
      documentUpsert,
      and(eq(documentUpsert.id, uploadedFile.upsertId), eq(documentUpsert.workspaceId, uploadedFile.workspaceId)),
    )
    .where(and(eq(uploadedFile.workspaceId, workspaceId), eq(uploadedFile.connectionId, connectionId)))
    .orderBy(desc(uploadedFile.createdAt), desc(uploadedFile.id));
}

/** #250: where the file `fileId` of the workspace is kept; undefined when the workspace has no such file. */
export async function findFileBlobKey(db: Db, workspaceId: string, fileId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ blobKey: uploadedFile.blobKey })
    .from(uploadedFile)
    .where(and(eq(uploadedFile.workspaceId, workspaceId), eq(uploadedFile.id, fileId)))
    .limit(1);
  return row?.blobKey;
}
