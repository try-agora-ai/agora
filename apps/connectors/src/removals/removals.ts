import { toPublicId } from "@agora/contracts";
import type { Deps } from "../deps.ts";
import { findFileDataSource, markFilesRemoved } from "../files/files.repo.ts";
import { markConnectorRemoved } from "../sync/sync.repo.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";

// #316: an Owner removed a file or a whole Connection, and the API, which decided who may (ADR-0044), asks the
// Connectors to take it out of the Core. Each removal can be repeated, and finishes what an earlier one left: the API
// asks again until the Core answered. Nothing is deleted: the rows are marked, and the objects stay in the storage
// (ADR-0024). Only ids and the outcome go to the log, never a name or a title (ADR-0014).

type CoreUnavailable = { code: "core_unavailable" };

/**
 * Takes the file out of the Core, then marks it removed. The Core first: a file marked while the Core still has it
 * would leave the list, and the Owner could not try again. The removal goes with a version taken now (#288), above
 * the one its upsert took, so an upsert of it still on the queue arrives superseded.
 */
export async function removeFile(
  deps: Pick<Deps, "db" | "core" | "clock" | "logger">,
  input: { workspaceId: string; fileId: string },
): Promise<{ ok: true; value: { removed: boolean } } | { ok: false; error: { code: "not_found" } | CoreUnavailable }> {
  const dataSourceId = await findFileDataSource(deps.db, input.workspaceId, input.fileId);
  if (dataSourceId === undefined) return { ok: false, error: { code: "not_found" } };
  const fields = { workspaceId: toPublicId("workspace", input.workspaceId), fileId: toPublicId("file", input.fileId) };
  const taken = await deps.core.removeDocument({
    workspace_id: fields.workspaceId,
    data_source_id: toPublicId("dataSource", dataSourceId),
    document_id: fields.fileId,
    version: await nextCoreVersion(deps.db),
  });
  if (!taken.ok) {
    deps.logger.warn("file removal failed", { ...fields, code: taken.error.code });
    return { ok: false, error: { code: "core_unavailable" } };
  }
  const removed = (await markFilesRemoved(deps.db, input.workspaceId, { fileId: input.fileId }, deps.clock.now())) > 0;
  deps.logger.info("file removed", { ...fields, outcome: removed ? "removed" : "already_removed" });
  return { ok: true, value: { removed } };
}

/**
 * Stops the Connection's connector and marks its files, wakes its sync, then takes its data source out of the Core. The marks first:
 * from their commit on, no batch reads the source and nothing new goes on the queue, and what was on it the Core
 * refuses once the data source is removed. The marks are taken whether or not the Core answers, so a repetition only
 * has the Core left to do. `removed` is true when this call marked something or the Core removed the data source.
 */
export async function removeConnection(
  deps: Pick<Deps, "db" | "core" | "clock" | "logger" | "syncResumer">,
  input: { workspaceId: string; connectionId: string; dataSourceId: string },
): Promise<{ ok: true; value: { removed: boolean } } | { ok: false; error: CoreUnavailable }> {
  const now = deps.clock.now();
  const { connector, files } = await deps.db.transaction(async (tx) => ({
    connector: await markConnectorRemoved(tx, input.workspaceId, input.connectionId, now),
    files: await markFilesRemoved(tx, input.workspaceId, { connectionId: input.connectionId }, now),
  }));
  const marked = connector !== undefined || files > 0;
  // A sync that waits (a delay of #317, a reconnection of #255) takes its step again now and ends, instead of up to an
  // hour later. A signal lost here only leaves it to end at its next look, which asks the provider nothing.
  if (connector?.syncId) await deps.syncResumer.resume({ syncId: connector.syncId });
  const fields = {
    workspaceId: toPublicId("workspace", input.workspaceId),
    connectionId: toPublicId("connection", input.connectionId),
  };
  const taken = await deps.core.removeDataSource({
    workspace_id: fields.workspaceId,
    data_source_id: toPublicId("dataSource", input.dataSourceId),
  });
  if (!taken.ok) {
    deps.logger.warn("connection removal failed", { ...fields, code: taken.error.code });
    return { ok: false, error: { code: "core_unavailable" } };
  }
  const removed = marked || taken.value.removed;
  deps.logger.info("connection removed", { ...fields, outcome: removed ? "removed" : "already_removed" });
  return { ok: true, value: { removed } };
}
