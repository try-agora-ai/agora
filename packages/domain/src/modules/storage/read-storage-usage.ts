import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listCollectionSources } from "../library/index.ts";
import { canSeeUsage } from "../policy/index.ts";
import { findLatestSnapshot } from "./storage.repo.ts";
import type { SnapshotDataSource } from "./storage.schema.ts";

type Count = { count: number; bytes: number };
type Knowledge = { documents: number; textBytes: number; chunks: number };

/**
 * #1319: what a Collection keeps, summed over the data sources it chose whole. A data source it chose only a node of
 * is not summed, since the snapshot holds sums by data source, not by node: `partial` says so.
 */
export type CollectionStorage = {
  collectionId: string;
  name: string;
  files: Count;
  knowledge: Knowledge;
  partial: boolean;
};

/** #1319: the workspace's latest storage snapshot, in all and by Collection. */
export type StorageUsage = {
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
 * a text: an Owner or a Manager sees it, as Usage (ADR-0107).
 */
export async function readStorageUsage(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<StorageUsage | null, { code: "forbidden" }>> {
  if (!canSeeUsage(auth)) return err({ code: "forbidden" });
  const snapshot = await findLatestSnapshot(deps.db, auth);
  if (!snapshot) return ok(null);
  const bySource = new Map(snapshot.dataSources.map((source) => [source.dataSourceId, source]));
  const collections = (await listCollectionSources(deps.db, auth)).map(({ collectionId, name, items }) => {
    const whole = new Set(items.filter((item) => item.nodeId === null).map((item) => item.dataSourceId));
    const sources = [...whole].flatMap((id) => bySource.get(id) ?? []);
    const total = (value: (source: SnapshotDataSource) => number) =>
      sources.reduce((sum, source) => sum + value(source), 0);
    return {
      collectionId,
      name,
      files: { count: total((source) => source.files), bytes: total((source) => source.fileBytes) },
      knowledge: {
        documents: total((source) => source.documents),
        textBytes: total((source) => source.textBytes),
        chunks: total((source) => source.chunks),
      },
      partial: items.some((item) => !whole.has(item.dataSourceId)),
    };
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
