import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { readPropagationAudience } from "../library/index.ts";
import { canReadDerivedMemory } from "../policy/index.ts";
import { findChain, findItem } from "./memory.repo.ts";
import { readMemoryAccess } from "./memory-access.ts";
import type { PropagationDeps } from "./propagate-memory.ts";
import { listDerivativeVersions, listPropagationRoutes, primaryCollectionIds } from "./propagation.repo.ts";
import { distributionAllowed } from "./propagation-access.ts";

/** A withdrawal is only an authorized tombstone. Its statement, old citation content and rationale never return. */
export async function digestWithdrawal(
  tx: Tx,
  deps: PropagationDeps,
  auth: AuthContext,
  collectionId: string,
  versionId: string,
) {
  const rows = await listDerivativeVersions(tx, auth);
  const selected = rows.find((row) => row.version.id === versionId && row.identity.collectionId === collectionId);
  if (!selected) return null;
  const primary = await findItem(tx, auth, selected.identity.roomId, selected.version.memoryVersionId);
  if (primary?.status !== "retracted" || !primary.retractedAt || primary.erased || primary.contestedAt) return null;
  const chain = await findChain(tx, auth, selected.identity.roomId, primary.id);
  if (chain[0]?.id !== primary.id || chain.some((item) => item.erased || item.contestedAt)) return null;
  const audience = await readPropagationAudience(tx, auth);
  const routes = await listPropagationRoutes(tx, auth);
  const sourceCollections = await primaryCollectionIds(tx, auth, primary.id);
  const visited = new Set<string>();
  let row: typeof selected | undefined = selected;
  while (row) {
    if (visited.has(row.version.id)) return null;
    visited.add(row.version.id);
    const route = routes.find((route) => route.id === row?.version.routeId);
    if (
      !route ||
      route.roomId !== selected.identity.roomId ||
      route.collectionId !== row.identity.collectionId ||
      row.identity.chainId !== selected.identity.chainId ||
      row.version.memoryVersionId !== primary.id
    )
      return null;
    sourceCollections.push(row.identity.collectionId);
    if (row.version.parentVersionId) {
      const parent = rows.find((entry) => entry.version.id === row?.version.parentVersionId);
      if (
        !parent ||
        route.viaCollectionId !== parent.identity.collectionId ||
        parent.identity.roomId !== selected.identity.roomId
      )
        return null;
      row = parent;
    } else {
      if (route.viaCollectionId) return null;
      row = undefined;
    }
  }
  const access = await readMemoryAccess(tx, deps.logger, auth, selected.identity.roomId);
  if (
    !canReadDerivedMemory({
      destinationReadable: (audience.readers.get(collectionId) ?? []).some((reader) => reader.userId === auth.userId),
      sourceReadable: [
        access.ok && access.value.memoryEnabled,
        ...sourceCollections.map((id) =>
          (audience.readers.get(id) ?? []).some((reader) => reader.userId === auth.userId),
        ),
      ],
      valid: true,
    })
  )
    return null;
  for (const destinationId of sourceCollections) {
    if (
      !(await distributionAllowed(tx, deps, auth, audience, {
        roomId: selected.identity.roomId,
        collectionIds: sourceCollections,
        destinationId,
      }))
    )
      return null;
  }
  return primary.retractedAt;
}
