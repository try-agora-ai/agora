import { and, eq } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { roomMemoryMaintenance } from "./memory.schema.ts";

export async function readMaintenance(db: Db | Tx, auth: WorkspaceScope, roomId: string) {
  const [row] = await db
    .select()
    .from(roomMemoryMaintenance)
    .where(and(inWorkspace(roomMemoryMaintenance.workspaceId, auth), eq(roomMemoryMaintenance.roomId, roomId)));
  return row;
}

export async function advanceMaintenance(
  tx: Tx,
  auth: WorkspaceScope,
  roomId: string,
  throughSeq: number,
  hygieneAt: Date,
  now: Date,
  pendingSources?: Array<{ seqs: number[]; attempts: number }>,
) {
  await tx
    .insert(roomMemoryMaintenance)
    .values({
      id: uuidv7(now),
      workspaceId: auth.workspaceId,
      roomId,
      processedThroughSeq: throughSeq,
      pendingSources: pendingSources ?? [],
      hygieneAt,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [roomMemoryMaintenance.workspaceId, roomMemoryMaintenance.roomId],
      set: { processedThroughSeq: throughSeq, hygieneAt, ...(pendingSources !== undefined && { pendingSources }) },
    });
}
