import { randomUUID } from "node:crypto";
import { createCollection } from "../modules/library/create-collection.ts";
import { linkCollection } from "../modules/library/link-collection.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { DataSourceKind } from "../ports/library-index.ts";
import type { makeTestDeps } from "./deps.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

type IndexedDocument = { documentId: string; title: string; text: string; sourceUrl?: string };

/**
 * #250: a data source of the faked Core with `documents`, each one chunk, and a Collection of the whole data source
 * made by `owner` and linked to `roomId`, where the Owner is an admin. The Collection is what a run there searches.
 */
export async function collectionInRoom(
  deps: TestDeps,
  owner: AuthContext,
  roomId: string,
  input: { name: string; source: { name: string; kind: DataSourceKind }; documents: IndexedDocument[] },
): Promise<{ collectionId: string; dataSourceId: string }> {
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, input.source);
  for (const document of input.documents) deps.libraryIndex.addDocument(dataSourceId, document);
  const created = await createCollection(deps, owner, { name: input.name, items: [{ dataSourceId }] });
  if (!created.ok) throw new Error(created.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: created.value.id });
  if (!linked.ok) throw new Error(linked.error.code);
  return { collectionId: created.value.id, dataSourceId };
}
