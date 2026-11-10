import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { collectionMemoryDigest, type DigestReference } from "./collection-digest.schema.ts";
import { memoryPropagationRoute } from "./propagation.schema.ts";

export async function listDigests(db: Db | Tx, scope: WorkspaceScope, collectionId: string) {
  return db
    .select()
    .from(collectionMemoryDigest)
    .where(
      and(
        inWorkspace(collectionMemoryDigest.workspaceId, scope),
        eq(collectionMemoryDigest.collectionId, collectionId),
      ),
    )
    .orderBy(desc(collectionMemoryDigest.weekStart));
}

export async function recordDigest(
  tx: Tx,
  scope: WorkspaceScope,
  collectionId: string,
  weekStart: Date,
  entries: DigestReference[],
  now: Date,
) {
  const rows = await tx
    .insert(collectionMemoryDigest)
    .values({ id: uuidv7(now), workspaceId: scope.workspaceId, collectionId, weekStart, entries, createdAt: now })
    .onConflictDoNothing()
    .returning({ id: collectionMemoryDigest.id });
  const retained = (await listDigests(tx, scope, collectionId)).filter((digest) => !digest.clearedAt);
  for (const digest of retained.slice(12)) {
    await tx
      .update(collectionMemoryDigest)
      .set({ entries: [], clearedAt: now })
      .where(and(inWorkspace(collectionMemoryDigest.workspaceId, scope), eq(collectionMemoryDigest.id, digest.id)));
  }
  return rows.length > 0;
}

/** Scheduler discovery intentionally crosses workspaces, returning only routing ids, never source content. */
export async function dangerouslyDiscoverDigestCollections(db: Db, after?: string) {
  return db
    .selectDistinct({
      collectionId: memoryPropagationRoute.collectionId,
      workspaceId: memoryPropagationRoute.workspaceId,
    })
    .from(memoryPropagationRoute)
    .where(
      and(
        isNull(memoryPropagationRoute.disabledAt),
        after ? gt(memoryPropagationRoute.collectionId, after) : undefined,
      ),
    )
    .orderBy(memoryPropagationRoute.collectionId)
    .limit(100);
}
