import type { Deps } from "../../deps.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import type { IndexedStorage } from "../../ports/library-index.ts";
import type { SourceStorage } from "../../ports/library-sources.ts";
import { dangerouslyListWorkspacesWithoutSnapshot, insertSnapshot, SNAPSHOT_PAGE } from "./storage.repo.ts";
import type { SnapshotDataSource } from "./storage.schema.ts";

type SnapshotDeps = Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources">;

const sum = <T>(items: T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0);

/** The two services' sums by data source, in one list by id: a data source either of them knows. */
function byDataSource(index: IndexedStorage[], sources: SourceStorage): SnapshotDataSource[] {
  const merged = new Map<string, SnapshotDataSource>();
  const entry = (dataSourceId: string) => {
    const found = merged.get(dataSourceId);
    if (found) return found;
    const created = { dataSourceId, files: 0, fileBytes: 0, documents: 0, textBytes: 0, chunks: 0 };
    merged.set(dataSourceId, created);
    return created;
  };
  for (const source of sources.dataSources) Object.assign(entry(source.dataSourceId), source);
  for (const indexed of index) Object.assign(entry(indexed.dataSourceId), indexed);
  return [...merged.values()].sort((a, b) => a.dataSourceId.localeCompare(b.dataSourceId));
}

/**
 * Measures one workspace and writes the day's snapshot. Neither service is asked inside a transaction, and a service
 * that does not answer writes nothing: the snapshot before stays the latest, and the next run tries the day again.
 */
async function takeSnapshot(deps: SnapshotDeps, workspaceId: string, day: string, now: Date): Promise<boolean> {
  const [index, sources] = await Promise.allSettled([
    deps.libraryIndex.storageUsage(workspaceId),
    deps.librarySources.storageUsage(workspaceId),
  ]);
  if (index.status === "rejected" || sources.status === "rejected") {
    for (const [service, answer] of [
      ["core", index],
      ["connectors", sources],
    ] as const) {
      if (answer.status === "rejected") {
        deps.logger.warn("storage snapshot failed", { workspaceId, service, ...errorFields(answer.reason) });
      }
    }
    return false;
  }
  const dataSources = byDataSource(index.value, sources.value);
  return insertSnapshot(
    deps.db,
    { workspaceId },
    {
      id: uuidv7(now),
      day,
      files: sum(dataSources, (source) => source.files),
      fileBytes: sum(dataSources, (source) => source.fileBytes),
      attachments: sources.value.attachments.files,
      attachmentBytes: sources.value.attachments.bytes,
      documents: sum(dataSources, (source) => source.documents),
      textBytes: sum(dataSources, (source) => source.textBytes),
      chunks: sum(dataSources, (source) => source.chunks),
      dataSources,
      createdAt: now,
    },
  );
}

/**
 * #1319: one run of the daily storage snapshot (ADR-0147), from the Run Worker's sweep: a page of the workspaces with
 * no snapshot of today (UTC), each measured by asking the Connectors and the Core over HTTP, since neither database is
 * the API's. `after` is the cursor the run before gave; undefined once the last page was taken.
 */
export async function takeStorageSnapshots(deps: SnapshotDeps, after?: string) {
  const startedAt = performance.now();
  const now = deps.clock.now();
  const day = now.toISOString().slice(0, 10);
  const workspaces = await dangerouslyListWorkspacesWithoutSnapshot(deps.db, day, after);
  let taken = 0;
  for (const workspaceId of workspaces) {
    if (await takeSnapshot(deps, workspaceId, day, now)) taken += 1;
  }
  const failed = workspaces.length - taken;
  deps.logger.info("storage snapshots taken", {
    day,
    workspaces: workspaces.length,
    taken,
    failed,
    durationMs: Math.round(performance.now() - startedAt),
  });
  return { after: workspaces.length === SNAPSHOT_PAGE ? workspaces.at(-1) : undefined, taken, failed };
}
