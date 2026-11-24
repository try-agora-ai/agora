import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listCollections } from "../library/index.ts";
import { canSeeUsage } from "../policy/index.ts";
import { findLatestSnapshot } from "./storage.repo.ts";

type Count = { count: number; bytes: number };
type Knowledge = { documents: number; textBytes: number; chunks: number };

/** #1319: what a Collection kept on the snapshot's day, by the items it had then. */
type CollectionStorage = { collectionId: string; name: string; files: Count; knowledge: Knowledge };

/** #1319: the workspace's latest storage snapshot, in all and by Collection. */
type StorageUsage = {
  /** The UTC day measured, `YYYY-MM-DD`. */
  day: string;
  takenAt: Date;
  files: Count;
  attachments: Count;
  knowledge: Knowledge;
  collections: CollectionStorage[];
};

/**
 * #1319: the latest storage snapshot of the workspace, or null before the first. Sums only, never a name of a file or
 * a text: an Owner or a Manager sees it, as Usage (ADR-0107). The workspace's totals are whole; by Collection, only the
 * Collections the person sees (ADR-0045, ADR-0107), by name, and those that existed on the snapshot's day.
 */
export async function readStorageUsage(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<StorageUsage | null, { code: "forbidden" }>> {
  if (!canSeeUsage(auth)) return err({ code: "forbidden" });
  const snapshot = await findLatestSnapshot(deps.db, auth);
  if (!snapshot) return ok(null);
  const measured = new Map(snapshot.collections.map((entry) => [entry.collectionId, entry]));
  const { collections: visible } = await listCollections(deps, auth);
  const collections = visible.flatMap(({ id, name }) => {
    const entry = measured.get(id);
    if (!entry) return [];
    return [
      {
        collectionId: id,
        name,
        files: { count: entry.files, bytes: entry.fileBytes },
        knowledge: { documents: entry.documents, textBytes: entry.textBytes, chunks: entry.chunks },
      },
    ];
  });
  return ok({
    day: snapshot.day,
    takenAt: snapshot.createdAt,
    files: { count: snapshot.files, bytes: snapshot.fileBytes },
    attachments: { count: snapshot.attachments, bytes: snapshot.attachmentBytes },
    knowledge: { documents: snapshot.documents, textBytes: snapshot.textBytes, chunks: snapshot.chunks },
    collections,
  });
}

/**
 * ADR-0149: what the plan's limits count, from the latest snapshot: the bytes of files kept (the Library's and the
 * messages' attachments) and the chunks indexed; zero before the first snapshot. Numbers only, for the policy's facts.
 */
export async function findStoredTotals(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
): Promise<{ storedFileBytes: number; indexedChunks: number }> {
  const snapshot = await findLatestSnapshot(deps.db, scope);
  return {
    storedFileBytes: (snapshot?.fileBytes ?? 0) + (snapshot?.attachmentBytes ?? 0),
    indexedChunks: snapshot?.chunks ?? 0,
  };
}
