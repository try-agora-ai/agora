import type { Deps } from "../../deps.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import type { IndexStorage, StorageSelection } from "../../ports/library-index.ts";
import type { SourceStorage } from "../../ports/library-sources.ts";
import { listCollectionSources } from "../library/index.ts";
import { dangerouslyListWorkspacesWithoutSnapshot, insertSnapshot, SNAPSHOT_PAGE } from "./storage.repo.ts";
import type { SnapshotCollection, SnapshotDataSource } from "./storage.schema.ts";

type SnapshotDeps = Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources">;

type CollectionSources = Awaited<ReturnType<typeof listCollectionSources>>;

/** A file sent to the Library is a node `file_<id>` of its data source (#246, #911). */
const FILE_NODE = /^file_([0-9a-f-]{36})$/;

const sum = <T>(items: T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0);

/**
 * What each Collection asks beyond the data sources it chose whole: one selection per data source it chose nodes of
 * (and not whole), for the Core, and the files among those nodes, for the Connectors.
 */
function plan(collections: CollectionSources) {
  const selections: StorageSelection[] = [];
  const fileIds = new Set<string>();
  const byCollection = collections.map(({ collectionId, items }) => {
    const whole = new Set(items.filter((item) => item.nodeId === null).map((item) => item.dataSourceId));
    const nodes = new Map<string, string[]>();
    for (const { dataSourceId, nodeId } of items) {
      if (nodeId === null || whole.has(dataSourceId)) continue;
      nodes.set(dataSourceId, [...(nodes.get(dataSourceId) ?? []), nodeId]);
    }
    const ids: string[] = [];
    for (const [dataSourceId, [first, ...rest]] of nodes) {
      if (first === undefined) continue;
      const id = `${collectionId}/${dataSourceId}`;
      selections.push({ id, dataSourceId, nodeIds: [first, ...rest] });
      ids.push(id);
    }
    const files = new Set([...nodes.values()].flat().flatMap((nodeId) => FILE_NODE.exec(nodeId)?.[1] ?? []));
    for (const file of files) fileIds.add(file);
    return { collectionId, whole, selectionIds: ids, files };
  });
  return { selections, fileIds: [...fileIds], byCollection };
}

/** The two services' sums by data source, in one list by id: a data source either of them knows. */
function byDataSource(index: IndexStorage, sources: SourceStorage): SnapshotDataSource[] {
  const merged = new Map<string, SnapshotDataSource>();
  const entry = (dataSourceId: string) => {
    const found = merged.get(dataSourceId);
    if (found) return found;
    const created = { dataSourceId, files: 0, fileBytes: 0, documents: 0, textBytes: 0, chunks: 0 };
    merged.set(dataSourceId, created);
    return created;
  };
  for (const source of sources.dataSources) Object.assign(entry(source.dataSourceId), source);
  for (const indexed of index.dataSources) Object.assign(entry(indexed.dataSourceId), indexed);
  return [...merged.values()].sort((a, b) => a.dataSourceId.localeCompare(b.dataSourceId));
}

function byCollection(
  planned: ReturnType<typeof plan>["byCollection"],
  dataSources: SnapshotDataSource[],
  index: IndexStorage,
  sources: SourceStorage,
): SnapshotCollection[] {
  const source = new Map(dataSources.map((entry) => [entry.dataSourceId, entry]));
  const selection = new Map(index.selections.map((entry) => [entry.id, entry]));
  const file = new Map(sources.files.map((entry) => [entry.fileId, entry.sizeBytes]));
  return planned.map(({ collectionId, whole, selectionIds, files }) => {
    const wholes = [...whole].flatMap((id) => source.get(id) ?? []);
    const chosen = selectionIds.flatMap((id) => selection.get(id) ?? []);
    const chosenFiles = [...files].flatMap((id) => file.get(id) ?? []);
    return {
      collectionId,
      files: sum(wholes, (entry) => entry.files) + chosenFiles.length,
      fileBytes: sum(wholes, (entry) => entry.fileBytes) + sum(chosenFiles, (bytes) => bytes),
      documents: sum(wholes, (entry) => entry.documents) + sum(chosen, (entry) => entry.documents),
      textBytes: sum(wholes, (entry) => entry.textBytes) + sum(chosen, (entry) => entry.textBytes),
      chunks: sum(wholes, (entry) => entry.chunks) + sum(chosen, (entry) => entry.chunks),
    };
  });
}

type Outcome = "taken" | "already_taken" | "failed";

/**
 * Measures one workspace and writes the day's snapshot. Neither service is asked inside a transaction, and a service
 * that does not answer writes nothing: the snapshot before stays the latest, and the next run tries the day again.
 */
async function takeSnapshot(deps: SnapshotDeps, workspaceId: string, day: string, now: Date): Promise<Outcome> {
  const planned = plan(await listCollectionSources(deps.db, { workspaceId }));
  const [index, sources] = await Promise.allSettled([
    deps.libraryIndex.storageUsage(workspaceId, planned.selections),
    deps.librarySources.storageUsage(workspaceId, planned.fileIds),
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
    return "failed";
  }
  const dataSources = byDataSource(index.value, sources.value);
  const written = await insertSnapshot(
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
      collections: byCollection(planned.byCollection, dataSources, index.value, sources.value),
      createdAt: now,
    },
  );
  // Another replica wrote the day's snapshot first: the day is measured, which is no failure.
  return written ? "taken" : "already_taken";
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
  let failed = 0;
  for (const workspaceId of workspaces) {
    const outcome = await takeSnapshot(deps, workspaceId, day, now);
    if (outcome === "taken") taken += 1;
    if (outcome === "failed") failed += 1;
  }
  deps.logger.info("storage snapshots taken", {
    day,
    workspaces: workspaces.length,
    taken,
    failed,
    durationMs: Math.round(performance.now() - startedAt),
  });
  return { after: workspaces.length === SNAPSHOT_PAGE ? workspaces.at(-1) : undefined, taken, failed };
}
