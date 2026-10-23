import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { SearchHit, SearchSlice } from "../../ports/library-index.ts";
import { type ConnectionAccount, listConnectionAccounts, locationOf } from "./connections.repo.ts";
import { listRoomSearchItems } from "./room-collections.repo.ts";

/**
 * #319: a hit, with the Connection its document comes from, as the model reads it: `Notion (Product wiki)`, `Files`;
 * null for a data source no Connection of the workspace holds.
 */
export type RoomLibraryHit = SearchHit & { connection: string | null };

/** What a Room's search found, or that the Room has no Collection to search right now. */
type RoomLibrarySearch = { kind: "no_collection" } | { kind: "found"; hits: RoomLibraryHit[] };

function connectionOf(account: ConnectionAccount | undefined): string | null {
  if (account === undefined) return null;
  const location = locationOf(account);
  return location === null ? account.name : `${account.name} (${location})`;
}

/**
 * #250: a search of the agent in the Collections of the Room, as the Room has them now (Retrieval Tools, in the
 * model). Each one becomes slices of the Core at each call, as Dust resolves the view of each data source at each
 * tool call: a whole data source, or the nodes chosen in it. The Core always gets that filter (ADR-0042); with no
 * Collection, it is not asked at all. #319: `updatedAfter` cuts the search to documents changed after it, inside the
 * Core's filter.
 */
export async function searchRoomLibrary(
  deps: Pick<Deps, "db" | "libraryIndex">,
  auth: AuthContext,
  input: { roomId: string; query: string; topK: number; updatedAfter?: Date | undefined },
): Promise<RoomLibrarySearch> {
  const [first, ...rest] = slicesOf(await listRoomSearchItems(deps.db, auth, input.roomId));
  if (!first) return { kind: "no_collection" };
  const hits = await deps.libraryIndex.search(auth.workspaceId, {
    query: input.query,
    topK: input.topK,
    slices: [first, ...rest],
    updatedAfter: input.updatedAfter,
  });
  const accounts = await listConnectionAccounts(deps.db, auth, [...new Set(hits.map((hit) => hit.dataSourceId))]);
  return {
    kind: "found",
    hits: hits.map((hit) => ({ ...hit, connection: connectionOf(accounts.get(hit.dataSourceId)) })),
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
