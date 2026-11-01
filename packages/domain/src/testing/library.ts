import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { completeConnection } from "../modules/library/complete-connection.ts";
import { listConnectionRoots } from "../modules/library/connection-sync.ts";
import { createCollection } from "../modules/library/create-collection.ts";
import { ensureFilesConnection } from "../modules/library/files-connection.ts";
import { skill, skillVersionCollection } from "../modules/library/library.schema.ts";
import { linkCollection } from "../modules/library/link-collection.ts";
import { startConnection } from "../modules/library/start-connection.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { DataSourceKind } from "../ports/library-index.ts";
import type { makeTestDeps } from "./deps.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

type IndexedDocument = { documentId: string; title: string; text: string; sourceUrl?: string; updatedAt?: Date };

/**
 * #250: a data source of the faked Core with `documents`, each one chunk, and a Collection of the whole data source
 * made by `owner` and linked to `roomId`, where the Owner is an admin. The Collection is what a run there searches.
 */
export async function collectionInRoom(
  deps: TestDeps,
  owner: AuthContext,
  roomId: string,
  input: { name: string; source: { name: string; kind: DataSourceKind; id?: string }; documents: IndexedDocument[] },
): Promise<{ collectionId: string; dataSourceId: string }> {
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, input.source);
  for (const document of input.documents) deps.libraryIndex.addDocument(dataSourceId, document);
  const created = await createCollection(deps, owner, { name: input.name, items: [{ dataSourceId }] });
  if (!created.ok) throw new Error(created.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: created.value.id });
  if (!linked.ok) throw new Error(linked.error.code);
  return { collectionId: created.value.id, dataSourceId };
}

/**
 * #285: the three Connections of `owner`'s workspace, each with its data source in the faked Core: a Notion whose
 * workspace is "Product wiki", a Google Drive of agora-admin@acme.test, and the files. Returns the data sources.
 */
export async function connectedSources(
  deps: TestDeps,
  owner: AuthContext,
): Promise<{ notion: string; drive: string; files: string }> {
  const connect = async (provider: "notion" | "google_drive", account: { name: string; email: string | null }) => {
    const started = await startConnection(deps, owner, { provider });
    if (!started.ok) throw new Error(started.error.code);
    const back = deps.connectionCredentials.approve(started.value.authorizationUrl, { id: randomUUID(), ...account });
    const connected = await completeConnection(deps, owner, back);
    if (!connected.ok) throw new Error(connected.error.code);
    // Listing the roots the first time creates the Connection's data source.
    deps.librarySources.willListRoots(connected.value.connectionId, []);
    const listed = await listConnectionRoots(deps, owner, { connectionId: connected.value.connectionId });
    if (!listed.ok) throw new Error(listed.error.code);
  };
  await connect("notion", { name: "Product wiki", email: null });
  await connect("google_drive", { name: "Agora admin", email: "agora-admin@acme.test" });
  const files = await ensureFilesConnection(deps, owner);
  if (!files.ok) throw new Error(files.error.code);
  const sources = await deps.libraryIndex.listDataSources(owner.workspaceId);
  const of = (kind: DataSourceKind) => {
    const found = sources.find((source) => source.kind === kind);
    if (!found) throw new Error(`no ${kind} data source`);
    return found.id;
  };
  return { notion: of("notion"), drive: of("google_drive"), files: files.value.dataSourceId };
}

/**
 * #285: the three Connections of `owner`'s workspace (`connectedSources`) and the Collection "Product docs" of the
 * three whole data sources, linked to `roomId`, where the Owner is an admin.
 */
export async function connectedCollectionInRoom(
  deps: TestDeps,
  owner: AuthContext,
  roomId: string,
): Promise<{ collectionId: string; notion: string; drive: string; files: string }> {
  const sources = await connectedSources(deps, owner);
  const created = await createCollection(deps, owner, {
    name: "Product docs",
    items: [{ dataSourceId: sources.notion }, { dataSourceId: sources.drive }, { dataSourceId: sources.files }],
  });
  if (!created.ok) throw new Error(created.error.code);
  const linked = await linkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId: created.value.id });
  if (!linked.ok) throw new Error(linked.error.code);
  return { collectionId: created.value.id, ...sources };
}

/**
 * ADR-0082: the Skill's current version as one saved before a Skill lost its Collections, with rows of
 * `skill_version_collection` for `collectionIds`, which nothing writes anymore.
 */
export async function giveSkillOldCollections(
  deps: TestDeps,
  auth: AuthContext,
  skillId: string,
  collectionIds: string[],
): Promise<void> {
  const [row] = await deps.db
    .select({ versionId: skill.currentVersionId })
    .from(skill)
    .where(and(eq(skill.workspaceId, auth.workspaceId), eq(skill.id, skillId)));
  if (!row?.versionId) throw new Error("the Skill has no current version");
  const versionId = row.versionId;
  await deps.db.insert(skillVersionCollection).values(
    collectionIds.map((collectionId) => ({
      id: randomUUID(),
      workspaceId: auth.workspaceId,
      skillId,
      skillVersionId: versionId,
      collectionId,
      createdAt: new Date(),
    })),
  );
}
