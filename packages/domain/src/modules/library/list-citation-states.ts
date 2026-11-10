import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { matchesMemorySource, recallMemory } from "../memory/index.ts";
import { findEventsBySeqs, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { listConnectionAccounts, locationOf } from "./connections.repo.ts";

/**
 * What a citation is now (#285): where its document is, and whether it left its source; and, for a file sent, who sent
 * it (#298). Read when asked, never kept in the event, because the log of the Room does not change.
 */
export type CitationState = {
  number: number;
  location: string | null;
  deletedAtSource: boolean;
  uploadedBy: string | null;
  /** #955: the document is a file of a Collection's own folder, not of the workspace's Files. */
  inCollectionFolder: boolean;
};

/** The kinds of Connection whose files are sent, not synced: they say who sent each. */
const SENT_KINDS: ReadonlySet<string> = new Set(["files", "collection_folder"]);

/** The Core answers for at most this many ids at a time (ADR-0045). */
const FIND_LIMIT = 256;

/**
 * The documents among `documentIds` that the data source still has in the Core. The Connectors take out of the Core
 * what left its source (ADR-0049, the sweep), so a document missing there is one the agent can no longer find; a data
 * source the workspace no longer has keeps none.
 */
async function documentsStillIndexed(
  deps: Pick<Deps, "libraryIndex">,
  auth: AuthContext,
  dataSourceId: string,
  documentIds: string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < documentIds.length; start += FIND_LIMIT) {
    const nodes = await deps.libraryIndex.findNodes(
      auth.workspaceId,
      dataSourceId,
      documentIds.slice(start, start + FIND_LIMIT),
    );
    for (const node of nodes ?? []) found.add(node.id);
  }
  return found;
}

/**
 * #298: the name of who sent each file, by file, among the files of each Connection of the files (the workspace's Files
 * or, #955, a Collection's folder): the Connectors give only the workspace's files, and the names only of people who
 * were in it. One call per Connection for the files of all the replies.
 */
async function uploadersOf(
  deps: Pick<Deps, "db" | "librarySources">,
  auth: AuthContext,
  fileIdsByConnection: Map<string, string[]>,
): Promise<Map<string, string>> {
  const files = [];
  for (const [connectionId, fileIds] of fileIdsByConnection) {
    // The Connectors take at most 256 ids in one lookup.
    for (let start = 0; start < fileIds.length; start += FIND_LIMIT) {
      files.push(
        ...(await deps.librarySources.listFiles(
          auth.workspaceId,
          connectionId,
          fileIds.slice(start, start + FIND_LIMIT),
        )),
      );
    }
  }
  const names = await findPeopleNamesEverInWorkspace(
    deps.db,
    auth,
    files.flatMap((file) => (file.uploadedBy === null ? [] : [file.uploadedBy])),
  );
  return new Map(
    files.flatMap((file) => {
      const name = file.uploadedBy === null ? undefined : names.get(file.uploadedBy);
      return name === undefined ? [] : [[file.id, name] as const];
    }),
  );
}

/**
 * #285: the state of the citations of the agents' replies among `seqs`, for whoever reads the Room; anyone else gets
 * `room_not_found`. The Core is asked once per data source cited, whatever the number of replies and citations.
 */
export async function listCitationStates(
  deps: Pick<Deps, "db" | "clock" | "logger" | "libraryIndex" | "librarySources">,
  auth: AuthContext,
  input: { roomId: string; seqs: number[] },
): Promise<Result<Array<{ seq: number; citations: CitationState[] }>, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  const cited = (await findEventsBySeqs(deps.db, auth, input.roomId, input.seqs)).flatMap((event) =>
    event.type === "message.posted" && event.payload.citations !== undefined && event.payload.citations.length > 0
      ? [{ seq: event.seq, citations: event.payload.citations }]
      : [],
  );
  const memory = cited.some((message) => message.citations.some((citation) => citation.sourceKind === "room_memory"))
    ? await recallMemory(deps, auth, { roomId: input.roomId, includeHistory: true })
    : null;
  const byDataSource = Map.groupBy(
    cited.flatMap((message) => message.citations).filter((citation) => citation.sourceKind !== "room_memory"),
    (citation) => citation.dataSourceId,
  );
  // No transaction is open: the calls to the Core run side by side, outside any lock.
  const indexed = new Map(
    await Promise.all(
      [...byDataSource].map(
        async ([dataSourceId, citations]) =>
          [
            dataSourceId,
            await documentsStillIndexed(deps, auth, dataSourceId, [...new Set(citations.map((c) => c.documentId))]),
          ] as const,
      ),
    ),
  );
  const accounts = await listConnectionAccounts(deps.db, auth, [...byDataSource.keys()]);
  const fileIds = new Map<string, Set<string>>();
  for (const citation of cited.flatMap((message) => message.citations)) {
    if (citation.sourceKind === "room_memory") continue;
    const holder = accounts.get(citation.dataSourceId);
    if (citation.fileId === null || !holder || !SENT_KINDS.has(holder.kind)) continue;
    fileIds.set(holder.id, (fileIds.get(holder.id) ?? new Set()).add(citation.fileId));
  }
  const uploaders = await uploadersOf(deps, auth, new Map([...fileIds].map(([id, ids]) => [id, [...ids]])));
  return ok(
    cited.map((message) => ({
      seq: message.seq,
      citations: message.citations.map((citation) =>
        citation.sourceKind === "room_memory"
          ? {
              number: citation.number,
              location: `Message #${citation.sources[0]?.seq}`,
              deletedAtSource: !memory?.ok || !memory.value.some((item) => matchesMemorySource(citation, item)),
              uploadedBy: null,
              inCollectionFolder: false,
            }
          : {
              number: citation.number,
              location: locationOf(accounts.get(citation.dataSourceId)),
              deletedAtSource: !indexed.get(citation.dataSourceId)?.has(citation.documentId),
              uploadedBy: citation.fileId === null ? null : (uploaders.get(citation.fileId) ?? null),
              inCollectionFolder: accounts.get(citation.dataSourceId)?.kind === "collection_folder",
            },
      ),
    })),
  );
}
