import { and, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { roomSummary } from "./memory.schema.ts";

const scope = (auth: WorkspaceScope, roomId: string) =>
  and(inWorkspace(roomSummary.workspaceId, auth), eq(roomSummary.roomId, roomId));
export async function latestCheckpoint(db: Db | Tx, auth: WorkspaceScope, roomId: string, beforeSeq?: number) {
  const [row] = await db
    .select()
    .from(roomSummary)
    .where(
      and(
        scope(auth, roomId),
        eq(roomSummary.complete, true),
        beforeSeq === undefined ? undefined : lte(roomSummary.throughSeq, beforeSeq),
      ),
    )
    .orderBy(desc(roomSummary.increment))
    .limit(1);
  return row;
}
export async function checkpointProgress(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  const [row] = await db
    .select()
    .from(roomSummary)
    .where(and(scope(auth, roomId), eq(roomSummary.complete, false)))
    .limit(1);
  return row;
}
export async function storeCheckpoint(tx: Tx, value: typeof roomSummary.$inferInsert) {
  await tx
    .insert(roomSummary)
    .values(value)
    .onConflictDoUpdate({
      target: [roomSummary.workspaceId, roomSummary.roomId, roomSummary.increment],
      set: value,
    });
  if (value.complete === false) return;
  const expired = await tx
    .select({ id: roomSummary.id })
    .from(roomSummary)
    .where(and(scope(value, value.roomId), eq(roomSummary.complete, true)))
    .orderBy(desc(roomSummary.increment))
    .offset(4);
  if (expired.length > 0)
    await tx
      .update(roomSummary)
      .set({ summary: "", record: "", memoryState: "", sourceSeqs: [] })
      .where(
        and(
          scope(value, value.roomId),
          inArray(
            roomSummary.id,
            expired.map((row) => row.id),
          ),
        ),
      );
}
export async function invalidateRoomCheckpoints(tx: Tx, auth: WorkspaceScope, roomId: string, now: Date) {
  await tx
    .update(roomSummary)
    .set({ summary: "", record: "", memoryState: "", sourceSeqs: [], invalidatedAt: now })
    .where(and(scope(auth, roomId), isNull(roomSummary.invalidatedAt)));
}

export async function checkpointVersions(db: Db, auth: WorkspaceScope, roomId: string) {
  return db
    .select({ increment: roomSummary.increment, summary: roomSummary.summary, record: roomSummary.record })
    .from(roomSummary)
    .where(and(scope(auth, roomId), eq(roomSummary.complete, true)))
    .orderBy(desc(roomSummary.increment));
}
