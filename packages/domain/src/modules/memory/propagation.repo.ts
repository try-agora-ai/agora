import { and, eq, isNull } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { findChain } from "./memory.repo.ts";
import { memoryItem } from "./memory.schema.ts";
import { memoryDerivative, memoryDerivativeVersion, memoryPropagationRoute } from "./propagation.schema.ts";

export async function listPropagationRoutes(db: Db | Tx, scope: WorkspaceScope, roomId?: string) {
  return db
    .select()
    .from(memoryPropagationRoute)
    .where(
      and(
        inWorkspace(memoryPropagationRoute.workspaceId, scope),
        isNull(memoryPropagationRoute.disabledAt),
        roomId ? eq(memoryPropagationRoute.roomId, roomId) : undefined,
      ),
    );
}

export async function insertPropagationRoute(
  tx: Tx,
  auth: AuthContext,
  input: {
    roomId: string;
    collectionId: string;
    viaCollectionId?: string;
    at: Date;
  },
) {
  const [route] = await tx
    .insert(memoryPropagationRoute)
    .values({
      id: uuidv7(input.at),
      workspaceId: auth.workspaceId,
      roomId: input.roomId,
      collectionId: input.collectionId,
      viaCollectionId: input.viaCollectionId ?? null,
      configuredBy: auth.userId,
      createdAt: input.at,
    })
    .onConflictDoNothing()
    .returning();
  return route;
}

export async function recordDerivative(
  tx: Tx,
  scope: WorkspaceScope,
  input: {
    roomId: string;
    chainId: string;
    collectionId: string;
    memoryVersionId: string;
    routeId: string;
    parentVersionId: string | null;
    at: Date;
  },
) {
  await tx
    .insert(memoryDerivative)
    .values({
      id: uuidv7(input.at),
      workspaceId: scope.workspaceId,
      roomId: input.roomId,
      chainId: input.chainId,
      collectionId: input.collectionId,
      createdAt: input.at,
    })
    .onConflictDoNothing();
  const [identity] = await tx
    .select()
    .from(memoryDerivative)
    .where(
      and(
        inWorkspace(memoryDerivative.workspaceId, scope),
        eq(memoryDerivative.chainId, input.chainId),
        eq(memoryDerivative.collectionId, input.collectionId),
      ),
    );
  if (!identity) throw new Error("Derivative identity missing after insert");
  const [added] = await tx
    .insert(memoryDerivativeVersion)
    .values({
      id: uuidv7(input.at),
      workspaceId: scope.workspaceId,
      derivativeId: identity.id,
      memoryVersionId: input.memoryVersionId,
      routeId: input.routeId,
      parentVersionId: input.parentVersionId,
      createdAt: input.at,
    })
    .onConflictDoNothing()
    .returning();
  const [version] = added
    ? [added]
    : await tx
        .select()
        .from(memoryDerivativeVersion)
        .where(
          and(
            inWorkspace(memoryDerivativeVersion.workspaceId, scope),
            eq(memoryDerivativeVersion.derivativeId, identity.id),
            eq(memoryDerivativeVersion.memoryVersionId, input.memoryVersionId),
            eq(memoryDerivativeVersion.routeId, input.routeId),
          ),
        );
  if (!version) throw new Error("Derivative version missing after insert");
  return { identity, version, added: !!added };
}

export async function listDerivativeVersions(db: Db | Tx, scope: WorkspaceScope) {
  return db
    .select({ identity: memoryDerivative, version: memoryDerivativeVersion })
    .from(memoryDerivative)
    .innerJoin(
      memoryDerivativeVersion,
      and(
        eq(memoryDerivativeVersion.workspaceId, memoryDerivative.workspaceId),
        eq(memoryDerivativeVersion.derivativeId, memoryDerivative.id),
      ),
    )
    .where(inWorkspace(memoryDerivative.workspaceId, scope));
}

export async function primaryCollectionIds(db: Db | Tx, scope: WorkspaceScope, versionId: string) {
  const [primary] = await db
    .select({ roomId: memoryItem.roomId })
    .from(memoryItem)
    .where(and(inWorkspace(memoryItem.workspaceId, scope), eq(memoryItem.id, versionId)));
  if (!primary?.roomId) return [];
  const chain = await findChain(db, scope, primary.roomId, versionId);
  const ids: string[] = [];
  // ADR-0116: a replacement never sheds provenance inherited from the source chain.
  for (const version of chain) {
    const [row] = await db
      .select({ collectionIds: memoryItem.originCollectionIds })
      .from(memoryItem)
      .where(and(inWorkspace(memoryItem.workspaceId, scope), eq(memoryItem.id, version.id)));
    ids.push(...(row?.collectionIds ?? []));
  }
  return [...new Set(ids)];
}
