import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { lockCollectionsFedBy, markItemsOfRemovedSource, type RemovedSource } from "./library.repo.ts";
import { countRoomsUsingAny } from "./room-collections.repo.ts";

/**
 * #316: what a removal would take from Rooms: the Rooms that use a Collection it feeds, and those Collections. The
 * decision of 2026-10-23 on the issue: removing is refused, as removing a linked Collection is (#248).
 */
export type SourceInUse = { code: "source_in_use"; roomCount: number; collectionCount: number };

/**
 * #316: the Collections fed by `source` lose it, unless one of them is linked to a Room: then nothing changes and the
 * refusal counts the Rooms and the Collections. Runs after the workspace's row (ADR-0026) and locks the Collections, so
 * a link under way is counted and one after it waits.
 */
export async function takeOutOfCollections(
  tx: Tx,
  auth: AuthContext,
  source: RemovedSource,
  now: Date,
): Promise<Result<void, SourceInUse>> {
  const collectionIds = await lockCollectionsFedBy(tx, auth, source);
  const inUse = await countRoomsUsingAny(tx, auth, collectionIds);
  if (inUse.roomCount > 0) return err({ code: "source_in_use", ...inUse });
  await markItemsOfRemovedSource(tx, auth, source, now);
  return ok(undefined);
}

/** #316: what became of a removal, as its log line and its metric say it. */
export type RemovalOutcome = "removed" | "forbidden" | "not_found" | "source_in_use" | "source_unavailable";

/** One log line per removal and outcome, with ids only: never the name of the file nor of the Connection (ADR-0014). */
export function logRemoval(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  removed: { connectionId: string } | { fileId: string },
  outcome: RemovalOutcome,
): void {
  deps.logger.info("connectionId" in removed ? "library connection removal" : "library file removal", {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    ...("connectionId" in removed
      ? { connectionId: toPublicId("connection", removed.connectionId) }
      : { fileId: toPublicId("file", removed.fileId) }),
    outcome,
  });
}
