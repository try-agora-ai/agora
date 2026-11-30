import { and, asc, countDistinct, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { ConnectedAccount, OAuthProvider } from "../../ports/connection-credentials.ts";
import { collectionItem, connection, oauthState, type PendingTool } from "./library.schema.ts";

// The only functions that touch `connection` and `oauth_state`. Each one is limited to the caller's workspace.

/** A Connection of the workspace; `dataSourceId` is null until the Core created its data source. */
export type ConnectionRecord = { id: string; name: string; dataSourceId: string | null };

const asProvider = (value: string): OAuthProvider => {
  // The check constraints on oauth_state.provider and connection.kind allow only these for a source.
  if (value === "notion" || value === "google_drive") return value;
  throw new Error(`A source has an unknown provider: ${value}`);
};

const columns = { id: connection.id, name: connection.name, dataSourceId: connection.dataSourceId };
const isActiveFiles = and(eq(connection.kind, "files"), eq(connection.status, "active"));
const isActiveFolderOf = (collectionId: string) =>
  and(
    eq(connection.kind, "collection_folder"),
    eq(connection.status, "active"),
    eq(connection.collectionId, collectionId),
  );

/**
 * The active Connection of the files of the caller's workspace, if one was created; with `collectionId`, the folder of
 * that Collection instead (#911).
 */
export async function findFilesConnection(
  db: Db | Tx,
  auth: AuthContext,
  collectionId?: string | undefined,
): Promise<ConnectionRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(connection)
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        collectionId === undefined ? isActiveFiles : isActiveFolderOf(collectionId),
      ),
    )
    .limit(1);
  return row;
}

/**
 * #911: the data sources of the folders of the workspace's Collections, removed ones included: each belongs to its
 * Collection alone, so none is listed for browsing nor chosen as an item.
 */
export async function listFolderDataSourceIds(db: Db | Tx, auth: AuthContext): Promise<Set<string | null>> {
  const rows = await db
    .select({ dataSourceId: connection.dataSourceId })
    .from(connection)
    .where(and(inWorkspace(connection.workspaceId, auth), eq(connection.kind, "collection_folder")));
  // A folder whose data source the Core has not created yet holds no file: its null matches no data source.
  return new Set(rows.map((row) => row.dataSourceId));
}

/**
 * Inserts the Connection of the files unless the workspace has one, or, with `collectionId`, the folder of that
 * Collection unless it has one (#911): the unique index decides between two callers at the same time, and the one that
 * loses inserts nothing.
 */
export async function insertFilesConnectionIfMissing(
  tx: Tx,
  auth: AuthContext,
  row: { id: string; name: string; now: Date; collectionId?: string | undefined },
): Promise<void> {
  const kind = row.collectionId === undefined ? "files" : "collection_folder";
  await tx
    .insert(connection)
    .values({
      id: row.id,
      workspaceId: auth.workspaceId,
      kind,
      collectionId: row.collectionId,
      name: row.name,
      createdAt: row.now,
      status: "active",
    })
    // #955: only the partial index of one active per workspace, or per Collection, is absorbed; any other conflict
    // (an id taken) fails. The predicate repeats the index's, which Postgres needs to pick it.
    .onConflictDoNothing(
      kind === "files"
        ? {
            target: connection.workspaceId,
            where: sql`${connection.kind} = 'files' and ${connection.status} = 'active'`,
          }
        : {
            target: connection.collectionId,
            where: sql`${connection.kind} = 'collection_folder' and ${connection.status} = 'active'`,
          },
    );
}

/** Records the Core's data source of the Connection, once: the Core gives the same one to every caller. */
export async function setConnectionDataSource(
  db: Db | Tx,
  auth: AuthContext,
  connectionId: string,
  dataSourceId: string,
): Promise<void> {
  await db
    .update(connection)
    .set({ dataSourceId })
    .where(
      and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), isNull(connection.dataSourceId)),
    );
}

/** #316: a Connection of the workspace as its removal reads it, removed ones included. */
export type ConnectionForRemoval = {
  id: string;
  removed: boolean;
  dataSourceId: string | null;
  credentialId: string | null;
};

/**
 * #316: the Connection `connectionId` of the caller's workspace, removed or not, locked until the transaction ends: two
 * removals of it take turns, and the second sees it removed. Locked after the workspace and before the Collections.
 */
export async function lockConnectionForRemoval(
  tx: Tx,
  auth: AuthContext,
  connectionId: string,
): Promise<ConnectionForRemoval | undefined> {
  const [row] = await tx
    .select({
      id: connection.id,
      status: connection.status,
      dataSourceId: connection.dataSourceId,
      credentialId: connection.credentialId,
      kind: connection.kind,
    })
    .from(connection)
    // ADR-0063: a Tool's Connection (`mcp`) leaves only with its Tool, by `retireTool`; here it is not found.
    .where(and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), ne(connection.kind, "mcp")))
    .for("update");
  // #911: nor is a Collection's folder, which belongs to its Collection.
  if (row?.kind === "collection_folder") return undefined;
  return (
    row && {
      id: row.id,
      removed: row.status === "removed",
      dataSourceId: row.dataSourceId,
      credentialId: row.credentialId,
    }
  );
}

/** #316: marks the Connection removed; the row stays (ADR-0024). */
export async function markConnectionRemoved(tx: Tx, auth: AuthContext, connectionId: string, now: Date): Promise<void> {
  await tx
    .update(connection)
    .set({ status: "removed", removedAt: now })
    .where(
      and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), eq(connection.status, "active")),
    );
}

/**
 * Keeps the hash of a new OAuth state of the caller, for `provider`, until `expiresAt`; with `connectionId`, the flow
 * reconnects that Connection (#255).
 */
export async function insertOAuthState(
  tx: Tx,
  auth: AuthContext,
  row: {
    id: string;
    provider: OAuthProvider;
    stateHash: string;
    now: Date;
    expiresAt: Date;
    connectionId?: string;
  },
): Promise<void> {
  await tx.insert(oauthState).values({
    id: row.id,
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    provider: row.provider,
    stateHash: row.stateHash,
    connectionId: row.connectionId ?? null,
    createdAt: row.now,
    expiresAt: row.expiresAt,
  });
}

/**
 * Takes the OAuth state of `stateHash` once and returns its provider, and the Connection it reconnects, if it does:
 * only one the caller started in this workspace, not taken yet and within its deadline. The condition is in the
 * update, so two returns with the same state cannot both take it.
 */
export async function consumeOAuthState(
  tx: Tx,
  auth: AuthContext,
  stateHash: string,
  now: Date,
): Promise<{ provider: OAuthProvider; connectionId: string | null } | undefined> {
  const [row] = await tx
    .update(oauthState)
    .set({ consumedAt: now })
    .where(
      and(
        inWorkspace(oauthState.workspaceId, auth),
        // Against CSRF: a state brought back in another person's session is not theirs to take.
        eq(oauthState.userId, auth.userId),
        eq(oauthState.stateHash, stateHash),
        // #642: a Tool's state is taken only by the Tools' return.
        ne(oauthState.provider, "mcp"),
        isNull(oauthState.consumedAt),
        gt(oauthState.expiresAt, now),
      ),
    )
    .returning({ provider: oauthState.provider, connectionId: oauthState.connectionId });
  return row && { provider: asProvider(row.provider), connectionId: row.connectionId };
}

/**
 * #642: keeps the state of a Tool's OAuth flow the caller starts: the Tool it creates at the return, or the Tool it
 * reconnects.
 */
export async function insertToolOAuthState(
  tx: Tx,
  auth: AuthContext,
  row: { id: string; stateHash: string; now: Date; expiresAt: Date } & (
    | { pendingTool: PendingTool }
    | { toolId: string; ownAccount?: boolean }
  ),
): Promise<void> {
  await tx.insert(oauthState).values({
    id: row.id,
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    provider: "mcp",
    stateHash: row.stateHash,
    toolId: "toolId" in row ? row.toolId : null,
    pendingTool: "pendingTool" in row ? row.pendingTool : null,
    ownAccount: "toolId" in row && row.ownAccount === true,
    createdAt: row.now,
    expiresAt: row.expiresAt,
  });
}

/** #642: takes a Tool's OAuth state once, as `consumeOAuthState` takes a source's: the Tool it creates or reconnects. */
export async function consumeToolOAuthState(
  tx: Tx,
  auth: AuthContext,
  stateHash: string,
  now: Date,
): Promise<{ pendingTool: PendingTool } | { toolId: string; ownAccount: boolean } | undefined> {
  const [row] = await tx
    .update(oauthState)
    .set({ consumedAt: now })
    .where(
      and(
        inWorkspace(oauthState.workspaceId, auth),
        // Against CSRF: a state brought back in another person's session is not theirs to take.
        eq(oauthState.userId, auth.userId),
        eq(oauthState.stateHash, stateHash),
        eq(oauthState.provider, "mcp"),
        isNull(oauthState.consumedAt),
        gt(oauthState.expiresAt, now),
      ),
    )
    .returning({ toolId: oauthState.toolId, pendingTool: oauthState.pendingTool, ownAccount: oauthState.ownAccount });
  if (!row) return undefined;
  // oauth_state_tool_check: a Tool's state has exactly one of the two.
  if (row.toolId !== null) return { toolId: row.toolId, ownAccount: row.ownAccount };
  if (row.pendingTool !== null) return { pendingTool: row.pendingTool };
  throw new Error("A Tool's OAuth state names no Tool");
}

/** A Connection to Notion or Google Drive, as connected by an Owner. */
export type SourceConnectionRecord = {
  id: string;
  kind: OAuthProvider;
  name: string;
  connectedBy: string;
  connectedAt: Date;
  account: ConnectedAccount;
};

export async function insertSourceConnection(
  tx: Tx,
  auth: AuthContext,
  row: { id: string; kind: OAuthProvider; name: string; now: Date; account: ConnectedAccount; credentialId: string },
): Promise<void> {
  await tx.insert(connection).values({
    id: row.id,
    workspaceId: auth.workspaceId,
    kind: row.kind,
    name: row.name,
    createdAt: row.now,
    status: "active",
    connectedBy: auth.userId,
    connectedAt: row.now,
    accountId: row.account.id,
    accountName: row.account.name,
    accountEmail: row.account.email,
    credentialId: row.credentialId,
  });
}

/**
 * The Connection was reconnected (#255): the person who did it, when, and the account that authorized now. The
 * credential is the same; the vault replaced its tokens. Whether the Connectors owe it a full load now; undefined when a
 * newer reconnection is recorded already.
 */
export async function setReconnectedConnection(
  tx: Tx,
  auth: AuthContext,
  row: { id: string; now: Date; account: ConnectedAccount; grant: number },
): Promise<{ fullLoadPending: boolean } | undefined> {
  const [updated] = await tx
    .update(connection)
    .set({
      connectedBy: auth.userId,
      connectedAt: row.now,
      accountId: row.account.id,
      accountName: row.account.name,
      accountEmail: row.account.email,
      credentialGrant: row.grant,
      // The account the row shows as the update locks it, not one read before the exchange: a reconnection recorded
      // meanwhile is the one this one changes from. A load still pending stays pending.
      fullLoadPending: sql`${connection.fullLoadPending} or ${connection.accountId} is distinct from ${row.account.id}`,
    })
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        eq(connection.id, row.id),
        // #255: only a newer authorization than the one recorded, so the row shows the account the vault holds.
        or(isNull(connection.credentialGrant), lt(connection.credentialGrant, row.grant)),
      ),
    )
    .returning({ fullLoadPending: connection.fullLoadPending });
  return updated;
}

/**
 * The Connectors confirmed they took the reconnection of authorization `grant` (#255): its full load, if one was
 * pending, is theirs now. A newer reconnection recorded since keeps it pending, for its own word to carry.
 */
export async function confirmFullLoad(
  db: Db | Tx,
  auth: AuthContext,
  row: { id: string; grant: number },
): Promise<void> {
  await db
    .update(connection)
    .set({ fullLoadPending: false })
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        eq(connection.id, row.id),
        eq(connection.credentialGrant, row.grant),
      ),
    );
}

/**
 * A Connection to Notion (#251) or Google Drive (#253) with what its connector needs: its provider, its data source,
 * once created, its credential, and the account at the provider it shows (#255).
 */
export type SyncedConnectionRecord = {
  id: string;
  name: string;
  provider: OAuthProvider;
  dataSourceId: string | null;
  credentialId: string;
  accountId: string | null;
  /** The authorization the row shows, and whether a reconnection left the Connectors a full load of it to take. */
  credentialGrant: number | null;
  fullLoadPending: boolean;
};

/** The active Connection to Notion or Google Drive `connectionId` of the caller's workspace, if there is one. */
export async function findSyncedConnection(
  db: Db | Tx,
  auth: AuthContext,
  connectionId: string,
): Promise<SyncedConnectionRecord | undefined> {
  const [row] = await db
    .select({
      ...columns,
      kind: connection.kind,
      credentialId: connection.credentialId,
      accountId: connection.accountId,
      credentialGrant: connection.credentialGrant,
      fullLoadPending: connection.fullLoadPending,
    })
    .from(connection)
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        eq(connection.id, connectionId),
        inArray(connection.kind, ["notion", "google_drive"]),
        eq(connection.status, "active"),
      ),
    );
  if (!row) return undefined;
  // The check constraint makes the credential present on every Connection that is not the files'.
  if (row.credentialId === null) throw new Error(`Connection ${row.id} of a source has no credential`);
  const { kind, ...record } = row;
  return { ...record, provider: asProvider(kind), credentialId: row.credentialId };
}

/** The active Connections to Notion and Google Drive of the caller's workspace, the oldest first. */
export async function listSourceConnections(db: Db | Tx, auth: AuthContext): Promise<SourceConnectionRecord[]> {
  const rows = await db
    .select({
      id: connection.id,
      kind: connection.kind,
      name: connection.name,
      connectedBy: connection.connectedBy,
      connectedAt: connection.connectedAt,
      accountId: connection.accountId,
      accountName: connection.accountName,
      accountEmail: connection.accountEmail,
    })
    .from(connection)
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        inArray(connection.kind, ["notion", "google_drive"]),
        eq(connection.status, "active"),
      ),
    )
    .orderBy(asc(connection.id));
  return rows.map((row) => {
    // The check constraint makes these present on every Connection that is not the files'.
    if (row.connectedBy === null || row.connectedAt === null || row.accountId === null) {
      throw new Error(`Connection ${row.id} of a source has no connector or account`);
    }
    return {
      id: row.id,
      kind: asProvider(row.kind),
      name: row.name,
      connectedBy: row.connectedBy,
      connectedAt: row.connectedAt,
      account: { id: row.accountId, name: row.accountName, email: row.accountEmail },
    };
  });
}

/** #285: the kind and the account of a Connection, as a citation of one of its documents says where it is. */
export type ConnectionAccount = {
  id: string;
  kind: string;
  name: string;
  accountName: string | null;
  accountEmail: string | null;
};

/**
 * Where a document of the Connection is, as the Connection's account names it: the workspace of Notion, the Google
 * account of Drive (glossary, "conectado por"). A file sent says nothing more than that it is a file.
 */
export function locationOf(account: ConnectionAccount | undefined): string | null {
  if (account?.kind === "notion") return account.accountName;
  if (account?.kind === "google_drive") return account.accountEmail ?? account.accountName;
  return null;
}

/** The Connection that holds each data source among `dataSourceIds`, removed ones included, by data source. */
export async function listConnectionAccounts(
  db: Db | Tx,
  auth: AuthContext,
  dataSourceIds: string[],
): Promise<Map<string, ConnectionAccount>> {
  if (dataSourceIds.length === 0) return new Map();
  const rows = await db
    .select({
      dataSourceId: connection.dataSourceId,
      id: connection.id,
      kind: connection.kind,
      name: connection.name,
      accountName: connection.accountName,
      accountEmail: connection.accountEmail,
    })
    .from(connection)
    .where(and(inWorkspace(connection.workspaceId, auth), inArray(connection.dataSourceId, dataSourceIds)));
  return new Map(
    rows.flatMap(({ dataSourceId, ...account }) => (dataSourceId === null ? [] : [[dataSourceId, account]])),
  );
}

/**
 * The kinds of Connection, in the order a screen names them: "Notion, Google Drive and Files"; #955: a Collection's
 * own folder last, as "Collection files".
 */
const CONNECTION_KINDS = ["notion", "google_drive", "files", "collection_folder"] as const;
type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** Where the items of a Collection come from, and how many active items it has. */
export type CollectionOrigin = { connectionKinds: ConnectionKind[]; itemCount: number };

/**
 * #285: the origin of each Collection among `collectionIds`, in one query: the kinds of the Connections whose data
 * sources its active items are in. A data source no Connection of the workspace holds says nothing.
 */
export async function listCollectionOrigins(
  db: Db | Tx,
  auth: AuthContext,
  collectionIds: string[],
): Promise<Map<string, CollectionOrigin>> {
  const origins = new Map<string, CollectionOrigin>(
    collectionIds.map((id) => [id, { connectionKinds: [], itemCount: 0 }]),
  );
  if (collectionIds.length === 0) return origins;
  const rows = await db
    .select({
      collectionId: collectionItem.collectionId,
      itemCount: countDistinct(collectionItem.id),
      kinds: sql<Array<string | null>>`array_agg(distinct ${connection.kind})`,
    })
    .from(collectionItem)
    .leftJoin(
      connection,
      and(
        eq(connection.workspaceId, collectionItem.workspaceId),
        eq(connection.dataSourceId, collectionItem.dataSourceId),
      ),
    )
    .where(
      and(
        inWorkspace(collectionItem.workspaceId, auth),
        eq(collectionItem.status, "active"),
        inArray(collectionItem.collectionId, collectionIds),
      ),
    )
    .groupBy(collectionItem.collectionId);
  for (const row of rows) {
    origins.set(row.collectionId, {
      connectionKinds: CONNECTION_KINDS.filter((kind) => row.kinds.includes(kind)),
      itemCount: row.itemCount,
    });
  }
  return origins;
}

/**
 * Launch pack: whether the Library has knowledge, for the checklist's "Add knowledge to the Library": an active
 * Connection other than a Tool's. The Files' one is created by the first file sent (#246).
 */
export async function hasKnowledgeConnection(db: Db | Tx, auth: AuthContext): Promise<boolean> {
  const n = await db.$count(
    connection,
    and(inWorkspace(connection.workspaceId, auth), eq(connection.status, "active"), ne(connection.kind, "mcp")),
  );
  return n > 0;
}

/**
 * #1414 (ADR-0174): whether the workspace has a knowledge Connection an agent can read: active, not a Tool's, with its
 * data source in the Core and no load of a reconnection pending. A source of "activated"; whether its content already
 * reached the Core's index is the Core's to know.
 */
export async function hasUsableKnowledgeConnection(db: Db | Tx, scope: WorkspaceScope): Promise<boolean> {
  const n = await db.$count(
    connection,
    and(
      inWorkspace(connection.workspaceId, scope),
      eq(connection.status, "active"),
      ne(connection.kind, "mcp"),
      isNotNull(connection.dataSourceId),
      eq(connection.fullLoadPending, false),
    ),
  );
  return n > 0;
}
