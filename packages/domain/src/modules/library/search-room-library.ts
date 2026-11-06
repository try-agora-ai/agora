import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { SearchHit, SearchSlice } from "../../ports/library-index.ts";
import { canRunAnswerFor } from "../policy/index.ts";
import { findPermissionsVersion, requireRoomAccess } from "../rooms/index.ts";
import { type ConnectionAccount, listConnectionAccounts, locationOf } from "./connections.repo.ts";
import { holdRoomCollections, listRoomSearchItems } from "./room-collections.repo.ts";
import { listRoomTools, type RoomTool } from "./room-tools.ts";
import { collectionsCovering, type RoomSearchItem } from "./search-labels.ts";

/**
 * #319: a hit, with the Connection its document comes from, as the model reads it: `Notion (Product wiki)`, `Files`;
 * null for a data source no Connection of the workspace holds. #307: and the Room's Collections that cover it (G2),
 * never empty.
 */
export type RoomLibraryHit = SearchHit & { connection: string | null; collectionIds: [string, ...string[]] };

/**
 * #307: what a Room's search may see, read in one snapshot: the items of its Collections and the version of its
 * permissions they belong to, which a run compares with its generation's before searching (G2).
 */
export type RoomSearchScope = {
  permissionsVersion: number;
  items: RoomSearchItem[];
  /** #384: the Tools the run's agent version was given that apply in the Room, in the same snapshot (ADR-0064). */
  tools: RoomTool[];
};

/**
 * What a Room's search found, or that the Room has no Collection to search right now. #307: `dropped`, the chunks the
 * index gave back that none of its Collections covers, left out.
 */
type RoomLibrarySearch = { kind: "no_collection" } | { kind: "found"; hits: RoomLibraryHit[]; dropped: number };

function connectionOf(account: ConnectionAccount | undefined): string | null {
  if (account === undefined) return null;
  const location = locationOf(account);
  return location === null ? account.name : `${account.name} (${location})`;
}

/**
 * #307: the Room's search scope now, its Collections' items and its permissions' version in one snapshot. #384: and the
 * Tools among `agentToolIds` that apply in it. #755 (ADR-0082): of the run's agent, `agentId`: the Collections it
 * reaches in the Room, never another agent's.
 */
export async function readRoomSearchScope(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; agentId: string; agentToolIds: string[] },
): Promise<RoomSearchScope | undefined> {
  const { roomId, agentId, agentToolIds } = input;
  return deps.db.transaction(
    async (tx) => {
      // #862: an offered closure outlives membership. Authorize the requester in the same snapshot as its scope;
      // canRunAnswerFor deliberately allows suspended members and Owners outside the Room (#304).
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId, canRunAnswerFor);
      if (!access.ok) return undefined;
      const permissionsVersion = await findPermissionsVersion(tx, auth, roomId);
      if (permissionsVersion === undefined) return undefined;
      const items = await listRoomSearchItems(tx, auth, roomId, agentId);
      return { permissionsVersion, items, tools: await listRoomTools(tx, auth, roomId, agentId, agentToolIds) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * #308, G4: how many of `documents` none of the Room's slices covers now, by the rule G2 labels a chunk with
 * (`collectionsCovering`): its data source chosen whole, or a node among its `parents`. #755: the slices of the
 * Collections the run's agent, `agentId`, reaches there. Read inside the caller's
 * transaction, which holds the Room's row, with the Room's Collections held too, so no change of their items lands
 * between this count and the caller's commit. A document without its parents (a source from before #308) is covered
 * only by a data source chosen whole.
 */
export async function countOutsideRoomSlices(
  tx: Tx,
  auth: AuthContext,
  roomId: string,
  agentId: string,
  documents: Array<{ dataSourceId: string; parents?: string[] | undefined }>,
): Promise<number> {
  if (documents.length === 0) return 0;
  await holdRoomCollections(tx, auth, roomId);
  const items = await listRoomSearchItems(tx, auth, roomId, agentId);
  return documents.filter(
    (document) =>
      collectionsCovering({ dataSourceId: document.dataSourceId, parents: document.parents ?? [] }, items).length === 0,
  ).length;
}

/**
 * #250: a search of the agent in the Collections of the Room, as the Room has them now (Retrieval Tools, in the
 * model). Each one becomes slices of the Core at each call, as Dust resolves the view of each data source at each
 * tool call: a whole data source, or the nodes chosen in it. The Core always gets that filter (ADR-0042); with no
 * Collection, it is not asked at all. #319: `updatedAfter` cuts the search to documents changed after it, inside the
 * Core's filter.
 *
 * #307, G2: `scope` is the one the caller read and compared with its permissions' version, so the search sees exactly
 * that; #755, as the run's agent reaches the Room. Each chunk the Core gives back is labelled with the Collections that
 * cover it, by the same slices; one none covers is not returned, whatever the index answered (defence in depth).
 */
export async function searchRoomLibrary(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
  input: {
    query: string;
    topK: number;
    updatedAfter?: Date | undefined;
    scope: RoomSearchScope;
  },
): Promise<RoomLibrarySearch> {
  const { items } = input.scope;
  const [first, ...rest] = slicesOf(items);
  if (!first) return { kind: "no_collection" };
  const found = await deps.libraryIndex.search(auth.workspaceId, {
    query: input.query,
    topK: input.topK,
    slices: [first, ...rest],
    updatedAfter: input.updatedAfter,
  });
  const labelled = found.flatMap((hit): Array<SearchHit & { collectionIds: [string, ...string[]] }> => {
    const [collectionId, ...more] = collectionsCovering(hit, items);
    return collectionId === undefined ? [] : [{ ...hit, collectionIds: [collectionId, ...more] }];
  });
  const accounts = await listConnectionAccounts(deps.db, auth, [...new Set(labelled.map((hit) => hit.dataSourceId))]);
  return {
    kind: "found",
    hits: labelled.map((hit) => ({ ...hit, connection: connectionOf(accounts.get(hit.dataSourceId)) })),
    dropped: found.length - labelled.length,
  };
}

/** One slice per data source: the whole of it when any Collection chose it whole, else the nodes chosen in it. */
function slicesOf(items: Array<{ dataSourceId: string; nodeId: string | null }>): SearchSlice[] {
  return [...Map.groupBy(items, (item) => item.dataSourceId)].map(([dataSourceId, chosen]) => {
    const nodeIds = [...new Set(chosen.map((item) => item.nodeId))];
    const [node, ...more] = nodeIds;
    if (nodeIds.includes(null) || node === undefined || node === null) return { dataSourceId };
    return { dataSourceId, nodeIds: [node, ...more.filter((id) => id !== null)] };
  });
}
