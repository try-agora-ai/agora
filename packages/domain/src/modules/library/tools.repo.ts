import { and, asc, desc, eq, exists, gt, inArray, ne, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import { agent } from "../agents/index.ts";
import { type ClassificationSource, classifyOperation, type OperationRisk } from "./classify-operation.ts";
import {
  agentVersionTool,
  connection,
  type ToolOperationState,
  tool,
  toolAccount,
  toolOperation,
  toolOperationChange,
} from "./library.schema.ts";
import {
  diffToolOperations,
  type KeptToolOperation,
  operationFingerprint,
  type ToolOperationsDiff,
} from "./tool-operation-diff.ts";
import { freeToolPrefix, suggestToolPrefix } from "./tool-prefix.ts";

// #382: the only functions that touch `tool` and `tool_operation`, and the Connections of `kind = 'mcp'`. Each one is
// limited to the caller's workspace, and no reading sees a retired Tool or a removed operation (ADR-0024).

/**
 * "Read", a write, ADR-0168, a sensitive write, which always asks, or, ADR-0119, "Off": never offered to a run.
 */
export type ToolAccess = OperationRisk | "off";

/** ADR-0168: where an operation's class came from; `judge_pending` while the judge has not answered. Null before it. */
export type ClassifiedBy = ClassificationSource | "judge_pending" | null;

/** #642: how the Tool's account was connected: a pasted API key, or the server's OAuth (ADR-0077). */
export type ToolAuthMethod = "api_key" | "oauth";

/** #624 (ADR-0078): whose account agents act as: the workspace's shared one, or each member's own. */
export type ToolAccountMode = "shared" | "personal";

/** An active Tool and what its Connection says of it: who connected it, when, the account and the credential. */
export type ToolRecord = {
  id: string;
  name: string;
  serverUrl: string;
  audienceCollectionId: string | null;
  connectionId: string;
  credentialId: string;
  /** #382: the vault's grant whose token and account the row shows, the one a replacement names. */
  credentialGrant: number;
  accountName: string;
  connectedBy: string;
  connectedAt: Date;
  /** #384: the grant whose token the server refused during a run; the Connection needs reconnecting while it holds it. */
  needsReconnectingGrant: number | null;
  /** #405: when the server first refused the token of `needsReconnectingGrant`. */
  needsReconnectingSince: Date | null;
  authMethod: ToolAuthMethod;
  accountMode: ToolAccountMode;
  /** #1401 (ADR-0166): `<service>_<alias>`, the stable start of the names of the Tool's actions. */
  prefix: string;
};

export type ToolOperationRecord = {
  toolId: string;
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  readOnlyHint: boolean;
  classifiedBy: ClassifiedBy;
};

const asAccess = (value: string): ToolAccess => {
  // tool_operation_access_check allows only these.
  if (value === "read" || value === "write" || value === "sensitive" || value === "off") return value;
  throw new Error(`A Tool's operation has an unknown access: ${value}`);
};

const asClassifiedBy = (value: string | null): ClassifiedBy => {
  // tool_operation_classified_by_check allows only these.
  if (
    value === null ||
    value === "annotation" ||
    value === "verb" ||
    value === "judge" ||
    value === "judge_pending" ||
    value === "owner"
  ) {
    return value;
  }
  throw new Error(`A Tool's operation has an unknown classification source: ${value}`);
};

const toolColumns = {
  id: tool.id,
  name: tool.name,
  serverUrl: tool.serverUrl,
  audienceCollectionId: tool.audienceCollectionId,
  connectionId: tool.connectionId,
  credentialId: connection.credentialId,
  credentialGrant: connection.credentialGrant,
  accountName: connection.accountName,
  connectedBy: connection.connectedBy,
  connectedAt: connection.connectedAt,
  needsReconnectingGrant: connection.needsReconnectingGrant,
  needsReconnectingSince: connection.needsReconnectingSince,
  authMethod: tool.authMethod,
  accountMode: tool.accountMode,
  prefix: tool.prefix,
};

type ToolRow = Omit<
  ToolRecord,
  "credentialId" | "credentialGrant" | "accountName" | "connectedBy" | "connectedAt" | "authMethod" | "accountMode"
> & {
  authMethod: string;
  accountMode: string;
  credentialId: string | null;
  credentialGrant: number | null;
  accountName: string | null;
  connectedBy: string | null;
  connectedAt: Date | null;
};

function toToolRecord(row: ToolRow): ToolRecord {
  const { credentialId, credentialGrant, accountName, connectedBy, connectedAt } = row;
  // connection_oauth_check: an `mcp` Connection always has who connected it, when, the account and the credential.
  if (credentialId === null || accountName === null || connectedBy === null || connectedAt === null) {
    throw new Error("A Tool's Connection lacks who connected it, its account or its credential");
  }
  // Null until the first replacement is recorded: the credential still holds the grant the vault starts it with.
  // tool_auth_method_check allows only these.
  if (row.authMethod !== "api_key" && row.authMethod !== "oauth") {
    throw new Error(`A Tool has an unknown way of connecting: ${row.authMethod}`);
  }
  // tool_account_mode_check allows only these.
  if (row.accountMode !== "shared" && row.accountMode !== "personal") {
    throw new Error(`A Tool has an unknown account mode: ${row.accountMode}`);
  }
  return {
    ...row,
    authMethod: row.authMethod,
    accountMode: row.accountMode,
    credentialId,
    credentialGrant: credentialGrant ?? 1,
    accountName,
    connectedBy,
    connectedAt,
  };
}

const isActiveTool = eq(tool.status, "active");
const joinConnection = and(eq(connection.workspaceId, tool.workspaceId), eq(connection.id, tool.connectionId));

/** The active Tools of the caller's workspace, the oldest first. */
export async function listToolRecords(db: Db | Tx, auth: AuthContext): Promise<ToolRecord[]> {
  const rows = await db
    .select(toolColumns)
    .from(tool)
    .innerJoin(connection, joinConnection)
    .where(and(inWorkspace(tool.workspaceId, auth), isActiveTool))
    .orderBy(asc(tool.createdAt), asc(tool.id));
  return rows.map(toToolRecord);
}

/** The active Tool of the caller's workspace; `undefined` when there is none with this id in it. */
export async function findToolRecord(
  db: Db | Tx,
  auth: WorkspaceScope,
  toolId: string,
): Promise<ToolRecord | undefined> {
  const [row] = await db
    .select(toolColumns)
    .from(tool)
    .innerJoin(connection, joinConnection)
    .where(and(inWorkspace(tool.workspaceId, auth), isActiveTool, eq(tool.id, toolId)))
    .limit(1);
  return row && toToolRecord(row);
}

/**
 * #384: the names of the active Tools of the caller's workspace among `toolIds`, by id: what an agent may be given and
 * shows. A retired Tool, or one of another workspace, is left out.
 */
export async function findActiveToolNames(
  db: Db | Tx,
  auth: AuthContext,
  toolIds: string[],
): Promise<Map<string, string>> {
  if (toolIds.length === 0) return new Map();
  const rows = await db
    .select({ id: tool.id, name: tool.name })
    .from(tool)
    .where(and(inWorkspace(tool.workspaceId, auth), isActiveTool, inArray(tool.id, toolIds)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * The active Tool, its row locked until the transaction ends: two changes to it take turns. It comes after the
 * workspace row and before a Collection's (ADR-0026, order of locks).
 */
export async function lockToolRecord(tx: Tx, auth: WorkspaceScope, toolId: string): Promise<ToolRecord | undefined> {
  const [locked] = await tx
    .select({ id: tool.id })
    .from(tool)
    .where(and(inWorkspace(tool.workspaceId, auth), isActiveTool, eq(tool.id, toolId)))
    .for("update");
  // Read again once the lock is held: a lock that waited re-reads only the row it locks, so a join in the same
  // statement would show the Connection as it was before the change it waited behind.
  return locked && findToolRecord(tx, auth, toolId);
}

/**
 * #1405: the active Tool, its row held `FOR SHARE` until the transaction ends: a retirement or a change of its audience,
 * which take it `FOR UPDATE`, waits; an insert that points at it by a foreign key (`FOR KEY SHARE`) does not.
 */
export async function holdToolRecord(tx: Tx, auth: AuthContext, toolId: string): Promise<ToolRecord | undefined> {
  const [held] = await tx
    .select({ id: tool.id })
    .from(tool)
    .where(and(inWorkspace(tool.workspaceId, auth), isActiveTool, eq(tool.id, toolId)))
    .for("share");
  // Read again once held, as `lockToolRecord` does.
  return held && findToolRecord(tx, auth, toolId);
}

/** The active operations of the Tools among `toolIds`, by Tool and then by name. */
export async function listToolOperationRecords(
  db: Db | Tx,
  auth: AuthContext,
  toolIds: string[],
): Promise<ToolOperationRecord[]> {
  if (toolIds.length === 0) return [];
  const rows = await db
    .select({
      toolId: toolOperation.toolId,
      name: toolOperation.name,
      description: toolOperation.description,
      inputSchema: toolOperation.inputSchema,
      access: toolOperation.access,
      readOnlyHint: toolOperation.readOnlyHint,
      classifiedBy: toolOperation.classifiedBy,
    })
    .from(toolOperation)
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        inArray(toolOperation.toolId, toolIds),
        eq(toolOperation.status, "active"),
      ),
    )
    .orderBy(asc(toolOperation.toolId), asc(toolOperation.name));
  return rows.map((row) => ({ ...row, access: asAccess(row.access), classifiedBy: asClassifiedBy(row.classifiedBy) }));
}

/**
 * Inserts the Tool and its Connection of `kind = 'mcp'`, connected now by the caller under the account they named,
 * with the credential the vault keeps. The account is the name the Owner gave, its id at the server included (E3).
 */
export async function insertTool(
  tx: Tx,
  auth: AuthContext,
  row: {
    id: string;
    connectionId: string;
    name: string;
    serverUrl: string;
    audienceCollectionId: string | null;
    accountName: string;
    credentialId: string;
    now: Date;
    authMethod: ToolAuthMethod;
    accountMode?: ToolAccountMode;
    /** #1401: the prefix the Owner asked for; suggested from the service and the account when absent. */
    prefix?: string;
  },
): Promise<void> {
  // #1401 (ADR-0166): the caller holds the workspace row (ADR-0026), so two Tools created at once take turns here. A
  // retired Tool's prefix stays taken: an old name never reaches another account.
  const taken = await tx.select({ prefix: tool.prefix }).from(tool).where(inWorkspace(tool.workspaceId, auth));
  const prefix = freeToolPrefix(row.prefix ?? suggestToolPrefix(row), new Set(taken.map((each) => each.prefix)));
  await tx.insert(connection).values({
    id: row.connectionId,
    workspaceId: auth.workspaceId,
    kind: "mcp",
    name: row.name,
    createdAt: row.now,
    status: "active",
    connectedBy: auth.userId,
    connectedAt: row.now,
    accountId: row.accountName,
    accountName: row.accountName,
    credentialId: row.credentialId,
  });
  await tx.insert(tool).values({
    id: row.id,
    workspaceId: auth.workspaceId,
    connectionId: row.connectionId,
    name: row.name,
    serverUrl: row.serverUrl,
    audienceCollectionId: row.audienceCollectionId,
    createdAt: row.now,
    status: "active",
    authMethod: row.authMethod,
    accountMode: row.accountMode ?? "shared",
    prefix,
  });
}

/**
 * Brings the Tool's operations to what the server offers now, by the same comparison as the daily refresh (#1407):
 * one it still offers as it was keeps how the Owner classified it; one whose description or schema changed takes them,
 * starts a new revision and, marked "Read", goes back to "Needs approval"; one it offers for the first time is
 * classified by `classifyOperation` (ADR-0168), sensitive and pending for the judge when no rule decides it; one it
 * stopped offering is marked removed. Each change is recorded in the Tool's
 * changes once the Tool has a list, so not at its creation. How many operations it has after.
 * #1402 (P5): an operation the server lists twice is taken once, as it listed it first (the daily refresh keeps its
 * own rule, #1407: such a list changes nothing).
 */
export async function syncToolOperations(
  tx: Tx,
  auth: WorkspaceScope,
  toolId: string,
  listed: ToolServerOperation[],
  now: Date,
): Promise<number> {
  const seen = new Set<string>();
  const offered = listed.filter((each) => !seen.has(each.name) && seen.add(each.name));
  const kept = await listKeptToolOperations(tx, auth, toolId);
  await applyToolOperationsDiff(tx, auth, toolId, diffToolOperations(kept, offered), now, { record: kept.length > 0 });
  return offered.length;
}

/**
 * #1407: the active Tools of every workspace, by id, a page of 100 after `after`, for the daily refresh of their lists.
 * Crosses workspaces on purpose: the refresh is the system's, and each Tool is then read within its own workspace.
 */
export async function dangerouslyListActiveTools(
  db: Db,
  after?: string,
): Promise<Array<{ id: string; workspaceId: string }>> {
  return db
    .select({ id: tool.id, workspaceId: tool.workspaceId })
    .from(tool)
    .where(and(isActiveTool, after ? gt(tool.id, after) : undefined))
    .orderBy(asc(tool.id))
    .limit(100);
}

/** #1407: the Tool's active operations as kept, with their fingerprints, for the comparison with the server's list. */
export async function listKeptToolOperations(
  tx: Tx,
  auth: WorkspaceScope,
  toolId: string,
): Promise<KeptToolOperation[]> {
  const rows = await tx
    .select({
      name: toolOperation.name,
      description: toolOperation.description,
      inputSchema: toolOperation.inputSchema,
      access: toolOperation.access,
      readOnlyHint: toolOperation.readOnlyHint,
      fingerprint: toolOperation.fingerprint,
    })
    .from(toolOperation)
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        eq(toolOperation.toolId, toolId),
        eq(toolOperation.status, "active"),
      ),
    )
    .orderBy(asc(toolOperation.name));
  return rows.map((row) => ({ ...row, access: asAccess(row.access) }));
}

/**
 * #1407 (ADR-0063, amended): applies what the refresh found to the Tool's operations and records each new, changed and
 * removed one with how it was before and after. A new one is classified by `classifyOperation` (ADR-0168); a hint alone is applied and
 * not recorded. The caller holds the Tool's row.
 */
export async function applyToolOperationsDiff(
  tx: Tx,
  auth: WorkspaceScope,
  toolId: string,
  diff: ToolOperationsDiff,
  now: Date,
  options: { record: boolean } = { record: true },
): Promise<void> {
  const ofOperation = (name: string) =>
    and(
      inWorkspace(toolOperation.workspaceId, auth),
      eq(toolOperation.toolId, toolId),
      eq(toolOperation.status, "active"),
      eq(toolOperation.name, name),
    );
  const changes: Array<{
    name: string;
    change: "added" | "changed" | "removed";
    before?: ToolOperationState;
    after?: ToolOperationState;
  }> = [];
  for (const operation of diff.removed) {
    await tx.update(toolOperation).set({ status: "removed", removedAt: now }).where(ofOperation(operation.name));
    changes.push({ name: operation.name, change: "removed", before: stateOf(operation, operation.access) });
  }
  // ADR-0168: a class the judge gave, or was to give, was for the description and schema before: the new revision
  // waits for its own judgement, sensitive until then. An Owner's class and a rule's follow the change as #1407 says.
  const judged = await judgedOperationNames(
    tx,
    auth,
    toolId,
    diff.changed.map(({ offered }) => offered.name),
  );
  for (const { before, offered, access: changedAccess } of diff.changed) {
    const rejudged = judged.has(offered.name);
    const access: ToolAccess = rejudged ? "sensitive" : changedAccess;
    await tx
      .update(toolOperation)
      .set({
        description: offered.description,
        inputSchema: offered.inputSchema,
        readOnlyHint: offered.readOnlyHint,
        fingerprint: operationFingerprint(offered),
        access,
        ...(rejudged && { classifiedBy: "judge_pending" }),
        // A new revision: an "Always allow" of the one before no longer holds (ADR-0119).
        revisionId: uuidv7(now),
      })
      .where(ofOperation(offered.name));
    changes.push({
      name: offered.name,
      change: "changed",
      before: stateOf(before, before.access),
      after: stateOf(offered, access),
    });
  }
  for (const operation of diff.hintChanged) {
    await tx.update(toolOperation).set({ readOnlyHint: operation.readOnlyHint }).where(ofOperation(operation.name));
  }
  for (const operation of diff.added) {
    const id = uuidv7(now);
    // ADR-0168: classified by the server's hint and the verb of its name, which only suggest; when no rule decides it
    // starts sensitive, for the judge's sweep.
    const classified = classifyOperation(operation);
    const access = classified?.access ?? "sensitive";
    await tx.insert(toolOperation).values({
      id,
      // Its first revision, never one of a row of the same name before it.
      revisionId: id,
      workspaceId: auth.workspaceId,
      toolId,
      name: operation.name,
      description: operation.description,
      inputSchema: operation.inputSchema,
      access,
      classifiedBy: classified?.source ?? "judge_pending",
      readOnlyHint: operation.readOnlyHint,
      fingerprint: operationFingerprint(operation),
      createdAt: now,
      status: "active",
    });
    changes.push({ name: operation.name, change: "added", after: stateOf(operation, access) });
  }
  if (changes.length === 0 || !options.record) return;
  await tx.insert(toolOperationChange).values(
    changes.map((each) => ({
      id: uuidv7(now),
      workspaceId: auth.workspaceId,
      toolId,
      operationName: each.name,
      change: each.change,
      before: each.before ?? null,
      after: each.after ?? null,
      createdAt: now,
    })),
  );
}

/** ADR-0168: which of the active operations `names` of the Tool the judge classified, or is to classify. */
async function judgedOperationNames(tx: Tx, auth: WorkspaceScope, toolId: string, names: string[]) {
  if (names.length === 0) return new Set<string>();
  const rows = await tx
    .select({ name: toolOperation.name })
    .from(toolOperation)
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        eq(toolOperation.toolId, toolId),
        eq(toolOperation.status, "active"),
        inArray(toolOperation.name, names),
        inArray(toolOperation.classifiedBy, ["judge", "judge_pending"]),
      ),
    );
  return new Set(rows.map((row) => row.name));
}

const stateOf = (
  operation: Pick<ToolServerOperation, "description" | "inputSchema">,
  access: ToolAccess,
): ToolOperationState => ({ description: operation.description, inputSchema: operation.inputSchema, access });

/** #1407: an operation's revision; a row from before `revision_id` is its own first revision. */
const revisionOf = sql<string>`coalesce(${toolOperation.revisionId}, ${toolOperation.id})`;

/**
 * #1407: the revision of the Tool's active operation `name`, `undefined` when the Tool does not offer it. A share lock
 * holds the operation until the caller's transaction ends: a refresh that changes it waits, so the revision read is the
 * one in force while the caller writes what depends on it.
 */
export async function holdOperationRevision(
  tx: Tx,
  auth: WorkspaceScope,
  toolId: string,
  name: string,
): Promise<string | undefined> {
  const [row] = await tx
    .select({ revisionId: revisionOf })
    .from(toolOperation)
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        eq(toolOperation.toolId, toolId),
        eq(toolOperation.status, "active"),
        eq(toolOperation.name, name),
      ),
    )
    .for("share");
  return row?.revisionId;
}

/**
 * #1407 (ADR-0063, amended): a condition true while the active operation `operation` of the Tool `toolId` is still in
 * the revision `revisionId`. An "Always allow" given for an earlier revision (its contract changed, or it left and came
 * back), or with none known, no longer holds; nor does one for an operation the Tool no longer offers. For the runs
 * module, which keeps the rules; the operation stays this module's table.
 */
export function operationInRevision(columns: {
  workspaceId: PgColumn;
  toolId: PgColumn;
  operation: PgColumn;
  revisionId: PgColumn;
}): SQL {
  return sql`exists (select 1 from ${toolOperation} where ${toolOperation.workspaceId} = ${columns.workspaceId} and ${toolOperation.toolId} = ${columns.toolId} and ${toolOperation.name} = ${columns.operation} and ${toolOperation.status} = 'active' and ${revisionOf} = ${columns.revisionId})`;
}

/** #1407: a change of a Tool's list, as the refresh recorded it. */
export type ToolOperationChangeRecord = {
  operationName: string;
  change: "added" | "changed" | "removed";
  before: ToolOperationState | null;
  after: ToolOperationState | null;
  createdAt: Date;
};

/** #1407: the latest `limit` changes of the Tool's list, the most recent first. */
export async function listToolOperationChangeRecords(
  db: Db | Tx,
  auth: AuthContext,
  toolId: string,
  limit: number,
): Promise<ToolOperationChangeRecord[]> {
  const rows = await db
    .select({
      operationName: toolOperationChange.operationName,
      change: toolOperationChange.change,
      before: toolOperationChange.before,
      after: toolOperationChange.after,
      createdAt: toolOperationChange.createdAt,
    })
    .from(toolOperationChange)
    .where(and(inWorkspace(toolOperationChange.workspaceId, auth), eq(toolOperationChange.toolId, toolId)))
    .orderBy(desc(toolOperationChange.createdAt), desc(toolOperationChange.id))
    .limit(limit);
  return rows.map((row) => {
    // tool_operation_change_change_check allows only these.
    if (row.change !== "added" && row.change !== "changed" && row.change !== "removed") {
      throw new Error(`A change of a Tool's list has an unknown kind: ${row.change}`);
    }
    return { ...row, change: row.change };
  });
}

/**
 * Sets how the active operation `name` of the Tool is classified, by an Owner (ADR-0168: the judge no longer changes
 * it); false when the Tool has no such operation.
 */
export async function setToolOperationAccess(
  tx: Tx,
  auth: AuthContext,
  toolId: string,
  change: { name: string; access: ToolAccess },
): Promise<boolean> {
  const updated = await tx
    .update(toolOperation)
    .set({ access: change.access, classifiedBy: "owner" })
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        eq(toolOperation.toolId, toolId),
        eq(toolOperation.status, "active"),
        eq(toolOperation.name, change.name),
      ),
    )
    .returning({ id: toolOperation.id });
  return updated.length > 0;
}

/** Sets the Tool's audience: the whole workspace (`null`) or one of its Collections. */
export async function setToolAudience(
  tx: Tx,
  auth: AuthContext,
  toolId: string,
  audienceCollectionId: string | null,
): Promise<void> {
  await tx
    .update(tool)
    .set({ audienceCollectionId })
    .where(and(inWorkspace(tool.workspaceId, auth), eq(tool.id, toolId), isActiveTool));
}

/**
 * The Tool's Connection was given a new token now, by the caller, under the account they named: the token of `grant`,
 * the one the vault returned for it.
 */
export async function setToolConnectionAccount(
  tx: Tx,
  auth: AuthContext,
  connectionId: string,
  change: { accountName: string; grant: number; now: Date },
): Promise<void> {
  await tx
    .update(connection)
    .set({
      connectedBy: auth.userId,
      connectedAt: change.now,
      accountId: change.accountName,
      accountName: change.accountName,
      credentialGrant: change.grant,
    })
    .where(and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), eq(connection.kind, "mcp")));
}

/**
 * #642: the Tool's Connection was reconnected now by the caller, through the server's OAuth: it holds the new credential
 * `credentialId`, whose grant starts again, and nothing refused of the old one counts any more.
 */
export async function setReconnectedToolCredential(
  tx: Tx,
  auth: AuthContext,
  connectionId: string,
  change: { credentialId: string; now: Date },
): Promise<void> {
  await tx
    .update(connection)
    .set({
      connectedBy: auth.userId,
      connectedAt: change.now,
      credentialId: change.credentialId,
      credentialGrant: null,
      needsReconnectingGrant: null,
      needsReconnectingSince: null,
    })
    .where(and(inWorkspace(connection.workspaceId, auth), eq(connection.id, connectionId), eq(connection.kind, "mcp")));
}

/** Marks the Tool retired by the caller, and its Connection removed with it (ADR-0024). */
export async function markToolRetired(
  tx: Tx,
  auth: AuthContext,
  record: { id: string; connectionId: string },
  now: Date,
): Promise<void> {
  await tx
    .update(tool)
    .set({ status: "retired", retiredBy: auth.userId, retiredAt: now })
    .where(and(inWorkspace(tool.workspaceId, auth), eq(tool.id, record.id), isActiveTool));
  await tx
    .update(connection)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        eq(connection.id, record.connectionId),
        eq(connection.kind, "mcp"),
      ),
    );
}

/** #384: the Tools each of `versionIds` was given, retired ones included, by version. */
export async function listVersionToolIds(
  db: Db | Tx,
  auth: AuthContext,
  versionIds: string[],
): Promise<Map<string, string[]>> {
  if (versionIds.length === 0) return new Map();
  const rows = await db
    .select({ versionId: agentVersionTool.agentVersionId, toolId: agentVersionTool.toolId })
    .from(agentVersionTool)
    .where(and(inWorkspace(agentVersionTool.workspaceId, auth), inArray(agentVersionTool.agentVersionId, versionIds)))
    .orderBy(asc(agentVersionTool.toolId));
  const byVersion = new Map<string, string[]>();
  for (const row of rows) byVersion.set(row.versionId, [...(byVersion.get(row.versionId) ?? []), row.toolId]);
  return byVersion;
}

/** #384: gives a version its Tools; a trigger refuses any later change. */
export async function insertVersionTools(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; versionId: string; toolIds: string[]; now: Date },
): Promise<void> {
  if (input.toolIds.length === 0) return;
  await tx.insert(agentVersionTool).values(
    input.toolIds.map((toolId) => ({
      id: uuidv7(input.now),
      workspaceId: auth.workspaceId,
      agentId: input.agentId,
      agentVersionId: input.versionId,
      toolId,
      createdAt: input.now,
    })),
  );
}

/**
 * #384: a run's call was refused the token of `grant` (401 or 403): the Connection needs reconnecting while it still
 * holds that grant. A token replaced since moved the grant on, and the late refusal of the old one marks nothing.
 * `at` counts only for the first refusal of the grant (#405). Whether it was marked.
 */
export async function markNeedsReconnecting(
  db: Db | Tx,
  auth: WorkspaceScope,
  change: { connectionId: string; credentialId: string; grant: number; at: Date },
): Promise<boolean> {
  const marked = await db
    .update(connection)
    .set({
      needsReconnectingGrant: change.grant,
      // #405: a second refusal of the same grant keeps the day of the first.
      needsReconnectingSince: sql`case when ${connection.needsReconnectingGrant} = ${change.grant} then coalesce(${connection.needsReconnectingSince}, ${change.at}) else ${change.at} end`,
    })
    .where(
      and(
        inWorkspace(connection.workspaceId, auth),
        eq(connection.id, change.connectionId),
        eq(connection.kind, "mcp"),
        eq(connection.status, "active"),
        // #642: a reconnection by OAuth gives a new credential, whose grant starts again at 1; a refusal of the old
        // one's token, heard late, marks nothing.
        eq(connection.credentialId, change.credentialId),
        // Null until the first replacement: the credential still holds the grant the vault starts it with.
        sql`coalesce(${connection.credentialGrant}, 1) = ${change.grant}`,
      ),
    )
    .returning({ id: connection.id });
  return marked.length > 0;
}

/** #624: a person's own account on a personal Tool, in use. */
export type ToolAccountRecord = {
  id: string;
  toolId: string;
  credentialId: string;
  connectedAt: Date;
  /** #625: when a run's server refused this account; `null` while it works. */
  needsReconnectingSince: Date | null;
};

const isActiveAccount = eq(toolAccount.status, "active");

/** #624: the caller's own accounts in use, by Tool. Only theirs: no reading here takes another person. */
export async function listOwnToolAccounts(db: Db | Tx, auth: AuthContext): Promise<ToolAccountRecord[]> {
  return db
    .select({
      id: toolAccount.id,
      toolId: toolAccount.toolId,
      credentialId: toolAccount.credentialId,
      connectedAt: toolAccount.createdAt,
      needsReconnectingSince: toolAccount.needsReconnectingSince,
    })
    .from(toolAccount)
    .where(and(inWorkspace(toolAccount.workspaceId, auth), eq(toolAccount.userId, auth.userId), isActiveAccount));
}

/** #624: how many people have their own account in use on each of `toolIds`; never who (ADR-0078). */
export async function countToolAccounts(
  db: Db | Tx,
  auth: AuthContext,
  toolIds: string[],
): Promise<Map<string, number>> {
  if (toolIds.length === 0) return new Map();
  const rows = await db
    .select({ toolId: toolAccount.toolId, count: sql<number>`count(*)::int` })
    .from(toolAccount)
    .where(and(inWorkspace(toolAccount.workspaceId, auth), inArray(toolAccount.toolId, toolIds), isActiveAccount))
    .groupBy(toolAccount.toolId);
  return new Map(rows.map((row) => [row.toolId, row.count]));
}

/** #624: the caller's own account on the Tool is now `credentialId`; one before it, if any, is marked removed. */
export async function replaceOwnToolAccount(
  tx: Tx,
  auth: AuthContext,
  change: { id: string; toolId: string; credentialId: string; now: Date },
): Promise<void> {
  await removeOwnToolAccount(tx, auth, change.toolId, change.now);
  await tx.insert(toolAccount).values({
    id: change.id,
    workspaceId: auth.workspaceId,
    toolId: change.toolId,
    userId: auth.userId,
    credentialId: change.credentialId,
    createdAt: change.now,
    status: "active",
  });
}

/** #624: marks the caller's own account on the Tool removed; whether there was one. */
export async function removeOwnToolAccount(tx: Tx, auth: AuthContext, toolId: string, now: Date): Promise<boolean> {
  const removed = await tx
    .update(toolAccount)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        inWorkspace(toolAccount.workspaceId, auth),
        eq(toolAccount.toolId, toolId),
        eq(toolAccount.userId, auth.userId),
        isActiveAccount,
      ),
    )
    .returning({ id: toolAccount.id });
  return removed.length > 0;
}

/**
 * #624: the Tool retired takes every personal account on it, which the vault retires with its connection. #685: who
 * the accounts were of, for the audit of a withdrawal.
 */
export async function removeToolAccounts(tx: Tx, auth: AuthContext, toolId: string, now: Date): Promise<string[]> {
  const removed = await tx
    .update(toolAccount)
    .set({ status: "removed", removedAt: now })
    .where(and(inWorkspace(toolAccount.workspaceId, auth), eq(toolAccount.toolId, toolId), isActiveAccount))
    .returning({ userId: toolAccount.userId });
  return removed.map((row) => row.userId);
}

/**
 * #625: a run's server refused the caller's own account `credentialId` on the Tool: only it needs reconnecting. A refusal
 * of an account the person replaced since, heard late, marks nothing; a second refusal keeps the day of the first.
 * Whether it was marked.
 */
export async function markOwnToolAccountNeedsReconnecting(
  db: Db | Tx,
  auth: AuthContext,
  change: { toolId: string; credentialId: string; at: Date },
): Promise<boolean> {
  const marked = await db
    .update(toolAccount)
    .set({ needsReconnectingSince: sql`coalesce(${toolAccount.needsReconnectingSince}, ${change.at})` })
    .where(
      and(
        inWorkspace(toolAccount.workspaceId, auth),
        eq(toolAccount.toolId, change.toolId),
        eq(toolAccount.userId, auth.userId),
        eq(toolAccount.credentialId, change.credentialId),
        isActiveAccount,
      ),
    )
    .returning({ id: toolAccount.id });
  return marked.length > 0;
}

/**
 * #625: whose account a Tool of the caller's workspace acts as, retired or not: an approval asked before it was retired
 * still belongs to the account it was asked with. `undefined` when there is no such Tool.
 */
export async function findToolAccountMode(
  db: Db | Tx,
  auth: AuthContext,
  toolId: string,
): Promise<ToolAccountMode | undefined> {
  const [row] = await db
    .select({ accountMode: tool.accountMode })
    .from(tool)
    .where(and(inWorkspace(tool.workspaceId, auth), eq(tool.id, toolId)))
    .limit(1);
  if (!row) return undefined;
  return row.accountMode === "personal" ? "personal" : "shared";
}

/** #429: the agents whose current version has `toolId`, by name, archived ones too: a Tool's "Used by". */
export async function listToolUsers(
  db: Db | Tx,
  auth: AuthContext,
  toolId: string,
): Promise<Array<{ id: string; name: string; archived: boolean }>> {
  const rows = await db
    .select({ id: agent.id, name: agent.name, status: agent.status })
    .from(agentVersionTool)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, agentVersionTool.workspaceId),
        eq(agent.id, agentVersionTool.agentId),
        eq(agent.currentVersionId, agentVersionTool.agentVersionId),
      ),
    )
    .where(and(inWorkspace(agentVersionTool.workspaceId, auth), eq(agentVersionTool.toolId, toolId)))
    .orderBy(asc(sql`lower(${agent.name})`), asc(agent.id));
  return rows.map((row) => ({ id: row.id, name: row.name, archived: row.status === "archived" }));
}

/** Launch pack: whether the workspace has an active Tool, for the checklist's "Connect a tool". */
export async function hasActiveTool(db: Db | Tx, auth: AuthContext): Promise<boolean> {
  const n = await db.$count(tool, and(inWorkspace(tool.workspaceId, auth), eq(tool.status, "active")));
  return n > 0;
}

/**
 * #1414 (ADR-0174): whether the workspace has a Tool an agent can use: active, with at least one active operation that
 * is not off. A source of "activated".
 */
export async function hasUsableTool(db: Db | Tx, scope: WorkspaceScope): Promise<boolean> {
  const n = await db.$count(
    tool,
    and(
      inWorkspace(tool.workspaceId, scope),
      eq(tool.status, "active"),
      exists(
        db
          .select({ id: toolOperation.id })
          .from(toolOperation)
          .where(
            and(
              eq(toolOperation.workspaceId, tool.workspaceId),
              eq(toolOperation.toolId, tool.id),
              eq(toolOperation.status, "active"),
              ne(toolOperation.access, "off"),
            ),
          ),
      ),
    ),
  );
  return n > 0;
}

/**
 * ADR-0168: the operations no rule classified and the judge has not answered yet, by id, a page of `limit` after
 * `after`, across workspaces: the judge's sweep runs for the whole service and walks the pages, so the operations it
 * skips (no credits, a failed judgement) never hold back the ones after them. Only what the judge reads, with the
 * revision it reads, and the ids to write its answer back.
 */
export async function dangerouslyListPendingOperationsAcrossWorkspaces(
  db: Db,
  input: { limit: number; after?: string | undefined },
): Promise<
  Array<{
    id: string;
    workspaceId: string;
    toolId: string;
    name: string;
    description: string | null;
    revisionId: string;
  }>
> {
  return db
    .select({
      id: toolOperation.id,
      workspaceId: toolOperation.workspaceId,
      toolId: toolOperation.toolId,
      name: toolOperation.name,
      description: toolOperation.description,
      revisionId: revisionOf,
    })
    .from(toolOperation)
    .where(
      and(
        eq(toolOperation.classifiedBy, "judge_pending"),
        eq(toolOperation.status, "active"),
        input.after === undefined ? undefined : gt(toolOperation.id, input.after),
      ),
    )
    .orderBy(asc(toolOperation.id))
    .limit(input.limit);
}

/**
 * ADR-0168: the judge's class of the operation `id`, while it is still pending and in the revision the judge read: an
 * Owner who corrected it meanwhile keeps their class, and a revision that came meanwhile stays pending for its own
 * judgement. Whether it was written.
 */
export async function setJudgedOperationAccess(
  db: Db,
  auth: WorkspaceScope,
  input: { id: string; revisionId: string; access: OperationRisk },
): Promise<boolean> {
  const updated = await db
    .update(toolOperation)
    .set({ access: input.access, classifiedBy: "judge" })
    .where(
      and(
        inWorkspace(toolOperation.workspaceId, auth),
        eq(toolOperation.id, input.id),
        eq(toolOperation.classifiedBy, "judge_pending"),
        eq(revisionOf, input.revisionId),
      ),
    )
    .returning({ id: toolOperation.id });
  return updated.length > 0;
}
