import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findEventsBySeqs, type MessageCitation, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { type ConnectionAccount, listConnectionAccounts } from "./connections.repo.ts";

/**
 * What a citation is now (#285): where its document is, and whether it left its source. Read when asked, never kept in
 * the event, because the log of the Room does not change.
 */
export type CitationState = { number: number; location: string | null; deletedAtSource: boolean };

/** The Core answers for at most this many ids at a time (ADR-0045). */
const FIND_LIMIT = 256;

/**
 * Where a document of the Connection is, as the Connection's account names it: the workspace of Notion, the Google
 * account of Drive (glossary, "conectado por"). A file sent says nothing more than that it is a file.
 */
function locationOf(account: ConnectionAccount | undefined): string | null {
  if (account?.kind === "notion") return account.accountName;
  if (account?.kind === "google_drive") return account.accountEmail ?? account.accountName;
  return null;
}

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
 * #285: the state of the citations of the agents' replies among `seqs`, for whoever reads the Room; anyone else gets
 * `room_not_found`. The Core is asked once per data source cited, whatever the number of replies and citations.
 */
export async function listCitationStates(
  deps: Pick<Deps, "db" | "logger" | "libraryIndex">,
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
  const byDataSource = Map.groupBy(
    cited.flatMap((message) => message.citations),
    (citation: MessageCitation) => citation.dataSourceId,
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
  return ok(
    cited.map((message) => ({
      seq: message.seq,
      citations: message.citations.map((citation) => ({
        number: citation.number,
        location: locationOf(accounts.get(citation.dataSourceId)),
        deletedAtSource: !indexed.get(citation.dataSourceId)?.has(citation.documentId),
      })),
    })),
  );
}
