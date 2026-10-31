import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { messageAttachment } from "../db/schema.ts";

// #709: the only functions that touch `message_attachment`. Each one is limited to the workspace and the Room given.

export type AttachmentRow = typeof messageAttachment.$inferSelect;

export async function insertAttachment(db: Db, row: typeof messageAttachment.$inferInsert): Promise<void> {
  await db.insert(messageAttachment).values(row);
}

/** The attachments of the Room among `ids`. */
export async function findAttachments(
  db: Db,
  input: { workspaceId: string; roomId: string; ids: string[] },
): Promise<AttachmentRow[]> {
  return db
    .select()
    .from(messageAttachment)
    .where(
      and(
        eq(messageAttachment.workspaceId, input.workspaceId),
        eq(messageAttachment.roomId, input.roomId),
        inArray(messageAttachment.id, input.ids),
      ),
    );
}
