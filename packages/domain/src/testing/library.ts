import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createAgent, editAgent, getAgent } from "../modules/agents/index.ts";
import { completeConnection } from "../modules/library/complete-connection.ts";
import { listConnectionRoots } from "../modules/library/connection-sync.ts";
import { createCollection } from "../modules/library/create-collection.ts";
import { ensureFilesConnection } from "../modules/library/files-connection.ts";
import { startConnection } from "../modules/library/start-connection.ts";
import { addRoomAgent, appendEvent, incrementPermissionsVersion, listRoomAgentIds } from "../modules/rooms/index.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import { ok } from "../platform/result.ts";
import type { DataSourceKind } from "../ports/library-index.ts";
import type { makeTestDeps } from "./deps.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

type IndexedDocument = { documentId: string; title: string; text: string; sourceUrl?: string; updatedAt?: Date };

/**
 * ADR-0082 (#758): `agentId` knows `collectionIds` from now on, in place of what it knew, saved by `owner` in a new
 * version of it; the Rooms it is in follow its knowledge, as an edit in the agent's page does.
 */
async function setAgentKnowledge(
  deps: TestDeps,
  owner: AuthContext,
  agentId: string,
  change: (known: string[]) => string[],
): Promise<void> {
  const agent = await getAgent(deps, owner, agentId);
  if (!agent.ok) throw new Error(agent.error.code);
  const { name, description, instructions, model, collections } = agent.value;
  const edited = await editAgent(deps, owner, agentId, {
    name,
    description,
    instructions,
    model: model.id,
    collectionIds: change(collections.map((known) => known.id)),
  });
  if (!edited.ok) throw new Error(edited.error.code);
}

/** ADR-0082 (#758): `agentId` knows `collectionIds` too. */
export const agentKnows = (deps: TestDeps, owner: AuthContext, agentId: string, collectionIds: string[]) =>
  setAgentKnowledge(deps, owner, agentId, (known) => [...known, ...collectionIds]);

/**
 * ADR-0082 (#758): each agent of `roomId` knows `collectionId`, which the Room then takes from them: what an admin's link
 * did before the knowledge moved to the agents.
 */
export async function roomAgentsKnow(deps: TestDeps, owner: AuthContext, roomId: string, collectionId: string) {
  const agentIds = await listRoomAgentIds(deps.db, owner, roomId);
  if (agentIds.length === 0) throw new Error("the Room has no agent to know the Collection");
  for (const agentId of agentIds) await agentKnows(deps, owner, agentId, [collectionId]);
}

/** ADR-0082 (#758): no agent of `roomId` knows `collectionId` anymore, so it leaves the Room: what an unlink did. */
export async function roomAgentsForget(deps: TestDeps, owner: AuthContext, roomId: string, collectionId: string) {
  for (const agentId of await listRoomAgentIds(deps.db, owner, roomId)) {
    await setAgentKnowledge(deps, owner, agentId, (known) => known.filter((id) => id !== collectionId));
  }
}

let agentsMade = 0;

/**
 * ADR-0082 (#758): what an admin's link did before the knowledge moved to the agents: `admin` makes an agent that knows
 * `collectionIds` and adds it to `roomId`, so the Room requires them, refused as the link was when an active member
 * does not read one. The agent's id, with the result of adding it.
 */
export async function agentBringingIn(
  deps: TestDeps,
  admin: AuthContext,
  roomId: string,
  collectionIds: string[],
): Promise<{ agentId: string; added: Awaited<ReturnType<typeof addRoomAgent>> }> {
  agentsMade += 1;
  const created = await createAgent(deps, admin, {
    name: `Keeper ${agentsMade}`,
    description: "Knows the Room's Collections",
    instructions: "Answer in one sentence.",
    model: "test-small",
    collectionIds,
  });
  if (!created.ok) throw new Error(created.error.code);
  const added = await addRoomAgent(deps, admin, { roomId, eventId: randomUUID(), agentId: created.value.id });
  return { agentId: created.value.id, added };
}

/** `agentBringingIn` with one Collection, answering only the result of adding the agent. */
export const bringIn = async (deps: TestDeps, admin: AuthContext, roomId: string, collectionId: string) =>
  (await agentBringingIn(deps, admin, roomId, [collectionId])).added;

/**
 * #758: a link an admin made before the knowledge moved to the agents (ADR-0082), as the Rooms kept it: a row of
 * `room_collection` with no agent and its `collection.added`, which nothing writes anymore.
 */
export async function linkedByAdminBefore(
  deps: TestDeps,
  owner: AuthContext,
  roomId: string,
  collectionId: string,
  name: string,
): Promise<void> {
  const payload = { collectionId, name, permissionsVersion: 0 };
  const written = await appendEvent(
    deps,
    owner,
    { roomId, eventId: randomUUID(), type: "collection.added", author: { type: "user", id: owner.userId }, payload },
    {
      authorize: async () => ok(undefined),
      change: async (tx) => {
        await tx.execute(sql`
          insert into room_collection (id, workspace_id, room_id, collection_id, linked_by, created_at, status)
          values (gen_random_uuid(), ${owner.workspaceId}, ${roomId}, ${collectionId}, ${owner.userId}, now(), 'active')`);
        payload.permissionsVersion = await incrementPermissionsVersion(tx, owner, roomId);
        return ok(undefined);
      },
    },
  );
  if (!written.ok) throw new Error(written.error.code);
}

/**
 * #250: a data source of the faked Core with `documents`, each one chunk, and a Collection of the whole data source
 * made by `owner`, which every agent of `roomId` knows (ADR-0082): what a run there searches.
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
  await roomAgentsKnow(deps, owner, roomId, created.value.id);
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
 * three whole data sources, which every agent of `roomId` knows (ADR-0082).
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
  await roomAgentsKnow(deps, owner, roomId, created.value.id);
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
  for (const collectionId of collectionIds) {
    await deps.db.execute(sql`
      insert into skill_version_collection (id, workspace_id, skill_id, skill_version_id, collection_id, created_at)
      select gen_random_uuid(), workspace_id, id, current_version_id, ${collectionId}, now()
      from skill where workspace_id = ${auth.workspaceId} and id = ${skillId}`);
  }
}
