import { and, asc, count, eq, sql } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { messageAttachment, uploadedFile } from "../db/schema.ts";

// #1319: what a workspace keeps here, for the API's daily storage snapshot. Only ids and numbers: never a name.

export type StorageUsage = {
  dataSources: { dataSourceId: string; files: number; fileBytes: number }[];
  attachments: { files: number; bytes: number };
  files: { id: string; sizeBytes: number }[];
};

// `sum` of a bigint is a numeric, which the driver hands as a string; a workspace stays far below 2^53 bytes.
const byteSum = (column: typeof uploadedFile.sizeBytes | typeof messageAttachment.sizeBytes) =>
  sql<number>`coalesce(sum(${column}), 0)::bigint`.mapWith(Number);

/** The sums of the workspace, and the bytes of each of `fileIds` that is its own and active. */
export async function readStorageUsage(db: Db, workspaceId: string, fileIds: string[]): Promise<StorageUsage> {
  const [dataSources, [attachments], files] = await Promise.all([
    db
      .select({ dataSourceId: uploadedFile.dataSourceId, files: count(), fileBytes: byteSum(uploadedFile.sizeBytes) })
      .from(uploadedFile)
      // A removed file left the Library; its object stays in the storage (ADR-0024) but is no longer the workspace's.
      .where(and(eq(uploadedFile.workspaceId, workspaceId), eq(uploadedFile.status, "active")))
      .groupBy(uploadedFile.dataSourceId)
      .orderBy(asc(uploadedFile.dataSourceId)),
    db
      .select({ files: count(), bytes: byteSum(messageAttachment.sizeBytes) })
      .from(messageAttachment)
      .where(eq(messageAttachment.workspaceId, workspaceId)),
    fileIds.length === 0
      ? []
      : db
          .select({ id: uploadedFile.id, sizeBytes: uploadedFile.sizeBytes })
          .from(uploadedFile)
          .where(
            and(
              eq(uploadedFile.workspaceId, workspaceId),
              eq(uploadedFile.status, "active"),
              // One parameter in Postgres' array form, not one per id: the list may pass the database's 65,535
              // parameters. The contract checked each id is a UUID.
              sql`${uploadedFile.id} = any(${`{${fileIds.join(",")}}`}::uuid[])`,
            ),
          )
          .orderBy(asc(uploadedFile.id)),
  ]);
  return { dataSources, attachments: attachments ?? { files: 0, bytes: 0 }, files };
}
