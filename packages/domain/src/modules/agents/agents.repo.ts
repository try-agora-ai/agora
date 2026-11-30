import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { mustExist } from "../../platform/must-exist.ts";
import type { ReasoningLevel } from "../../ports/agent-runtime.ts";
import { agent, agentVersion, modelSetting } from "./agents.schema.ts";

type AgentStatus = "active" | "archived";

/** #1292: how an agent reaches its model: by API key (the LLM gateway, ADR-0141) or by the workspace's subscription. */
export type ModelAccess = "api" | "subscription";

const asModelAccess = (access: string | null): ModelAccess | null => {
  // The check constraint on agent_version.model_access allows only these two.
  if (access === null || access === "api" || access === "subscription") return access;
  throw new Error(`agent_version.model_access has an unknown value: ${access}`);
};

const asReasoningLevel = (level: string): ReasoningLevel => {
  // The check constraint on agent_version.reasoning_level allows only these four.
  if (level === "off" || level === "low" || level === "medium" || level === "high") return level;
  throw new Error(`agent_version.reasoning_level has an unknown value: ${level}`);
};

/** #1309: why Agora saved a version itself: `model_retired` moved the agent off a model no longer offered. */
export type SystemChange = "model_retired";

const asSystemChange = (change: string | null): SystemChange | null => {
  // The check constraint on agent_version.system_change allows only this one.
  if (change === null || change === "model_retired") return change;
  throw new Error(`agent_version.system_change has an unknown value: ${change}`);
};

/** The columns of a version as the database has them, read into a record. */
const asVersion = <Row extends { modelAccess: string | null; reasoningLevel: string; systemChange: string | null }>(
  row: Row,
) => ({
  ...row,
  modelAccess: asModelAccess(row.modelAccess),
  reasoningLevel: asReasoningLevel(row.reasoningLevel),
  systemChange: asSystemChange(row.systemChange),
});

/** The configuration an agent had at one version (glossary: agent version). */
export type AgentVersionRecord = {
  id: string;
  number: number;
  name: string;
  description: string;
  instructions: string;
  model: string;
  /** #1292: by API key or by the subscription; `null` before #1292 (`agent_version.model_access`). */
  modelAccess: ModelAccess | null;
  /** #1302: how much the model reasons; `low` for a version written before #1302. */
  reasoningLevel: ReasoningLevel;
  /** The person who saved it; on a version Agora saved itself (#1309), the author of the version it follows. */
  createdBy: string;
  /** #1309: why Agora saved the version itself; `null` for one a person saved. */
  systemChange: SystemChange | null;
};

/** An agent with its current version. */
export type AgentRecord = {
  origin: string | null;
  id: string;
  name: string;
  status: AgentStatus;
  createdBy: string;
  current: AgentVersionRecord;
};

export type AgentFields = {
  name: string;
  description: string;
  instructions: string;
  /** The model's id as the provider has it, without the `subscription:` of the listing (#1292). */
  model: string;
  /** #1292: how the model is reached; left out, `null`, the rule of the versions written before #1292. */
  modelAccess?: ModelAccess | null | undefined;
  /** #1302: left out, `low` on a new version; an edit fills in the agent's own before it is written. */
  reasoningLevel?: ReasoningLevel | undefined;
  /**
   * #384: the Tools of the workspace the agent may use (P8). Left out, a new agent has none and an edit keeps the ones
   * the agent has; an empty list takes them all away. Written by `AgentTools`, not with the version's row.
   */
  toolIds?: string[] | undefined;
  /** #644: the Skills the agent uses, kept the same way as its Tools; written by `AgentSkills`. */
  skillIds?: string[] | undefined;
  /** #753 (ADR-0082): the Collections the agent knows, kept the same way as its Tools; written by `AgentCollections`. */
  collectionIds?: string[] | undefined;
};

const asStatus = (status: string): AgentStatus => {
  // The check constraint on agent.status allows only these two.
  if (status === "active" || status === "archived") return status;
  throw new Error(`agent.status has an unknown value: ${status}`);
};

const versionColumns = {
  id: agentVersion.id,
  number: agentVersion.number,
  name: agentVersion.name,
  description: agentVersion.description,
  instructions: agentVersion.instructions,
  model: agentVersion.model,
  modelAccess: agentVersion.modelAccess,
  reasoningLevel: agentVersion.reasoningLevel,
  createdBy: agentVersion.createdBy,
  systemChange: agentVersion.systemChange,
};

const agentColumns = {
  origin: agent.origin,
  id: agent.id,
  name: agent.name,
  status: agent.status,
  createdBy: agent.createdBy,
  current: versionColumns,
};

const toRecord = (row: {
  origin: string | null;
  id: string;
  name: string;
  status: string;
  createdBy: string;
  current: Omit<AgentVersionRecord, "modelAccess" | "reasoningLevel" | "systemChange"> & {
    modelAccess: string | null;
    reasoningLevel: string;
    systemChange: string | null;
  };
}) => ({ ...row, status: asStatus(row.status), current: asVersion(row.current) }) satisfies AgentRecord;

const withCurrentVersion = (db: Db | Tx) =>
  db
    .select(agentColumns)
    .from(agent)
    .innerJoin(
      agentVersion,
      and(eq(agentVersion.id, agent.currentVersionId), eq(agentVersion.workspaceId, agent.workspaceId)),
    );

/** Every agent of the caller's workspace, archived ones included, by name. */
export async function listAgentRecords(db: Db, auth: AuthContext): Promise<AgentRecord[]> {
  const rows = await withCurrentVersion(db)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.origin, "workspace")))
    .orderBy(asc(sql`lower(${agent.name})`), asc(agent.id));
  return rows.map(toRecord);
}

/** #1369: the workspace's own agents, by name, with whether each is archived: what Billing lists caps for. */
export async function listAgentNames(
  db: Db | Tx,
  auth: AuthContext,
): Promise<Array<{ id: string; name: string; archived: boolean }>> {
  const rows = await db
    .select({ id: agent.id, name: agent.name, status: agent.status })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.origin, "workspace")))
    .orderBy(asc(sql`lower(${agent.name})`), asc(agent.id));
  return rows.map((row) => ({ id: row.id, name: row.name, archived: asStatus(row.status) === "archived" }));
}

/** The agent of the caller's workspace; `undefined` when there is none with this id in it. */
export async function findAgentRecord(
  db: Db | Tx,
  auth: AuthContext,
  agentId: string,
): Promise<AgentRecord | undefined> {
  const [row] = await withCurrentVersion(db)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId)))
    .limit(1);
  return row && toRecord(row);
}

/**
 * The agent as this transaction just wrote it. Read inside the transaction, so the answer is this change and not
 * one another request committed right after it.
 */
export async function findWrittenAgentRecord(tx: Tx, auth: AuthContext, agentId: string): Promise<AgentRecord> {
  const record = await findAgentRecord(tx, auth, agentId);
  // Written in this same transaction, and agents are never deleted (ADR-0024).
  if (!record) throw new Error("An agent written by this transaction was not found in it");
  return record;
}

/**
 * The agent, its row locked until the transaction ends: two changes to the same agent take turns, so they never
 * both become the next version. It comes after the workspace row (ADR-0026, order of locks).
 * #757: `NO KEY UPDATE`, never `UPDATE`: an edit holding this row waits for the agent's Rooms, and a row that points to
 * the agent (a run queued under a Room's lock) must not wait for the edit, or the two wait for each other.
 */
export async function lockAgentRecord(tx: Tx, auth: AuthContext, agentId: string): Promise<AgentRecord | undefined> {
  await tx
    .select({ id: agent.id })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId)))
    .for("no key update");
  return findAgentRecord(tx, auth, agentId);
}

/**
 * #757 (ADR-0026): the agent's row held in share mode until the transaction ends, before a Room's: its entry into a
 * Room waits for a change of its knowledge in progress, which holds the row for update, or that change waits for it.
 */
export async function holdAgentRow(tx: Tx, auth: AuthContext, agentId: string): Promise<void> {
  await tx.execute(
    sql`select ${agent.id} from ${agent} where ${and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId))} for share`,
  );
}

/**
 * The current name and whether each agent of the caller's workspace among `agentIds` is archived, and who created it;
 * an id of another workspace is left out. What a Room shows of its agents and checks before they are added or mentioned
 * (#17), and who may edit them (#648).
 */
export async function findAgentSummaries(
  db: Db | Tx,
  auth: AuthContext,
  agentIds: string[],
): Promise<
  Map<
    string,
    { name: string; archived: boolean; createdBy: string; origin: string | null; templateAgent: string | null }
  >
> {
  if (agentIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      createdBy: agent.createdBy,
      origin: agent.origin,
      templateAgent: agent.templateAgent,
    })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), inArray(agent.id, agentIds)));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        name: row.name,
        archived: asStatus(row.status) === "archived",
        createdBy: row.createdBy,
        origin: row.origin,
        // #1411 (ADR-0175): the template agent it was written for, `<template>.<key>`; `null` for any other agent.
        templateAgent: row.templateAgent,
      },
    ]),
  );
}

/**
 * #1328: the description of each agent's current version, what its creator wrote of what it does: the turn's judge
 * reads it to tell which agent a line is for.
 */
export async function findAgentDescriptions(
  db: Db | Tx,
  auth: AuthContext,
  agentIds: string[],
): Promise<Map<string, string>> {
  if (agentIds.length === 0) return new Map();
  const rows = await db
    .select({ id: agent.id, description: agentVersion.description })
    .from(agent)
    .innerJoin(
      agentVersion,
      and(eq(agentVersion.workspaceId, agent.workspaceId), eq(agentVersion.id, agent.currentVersionId)),
    )
    .where(and(inWorkspace(agent.workspaceId, auth), inArray(agent.id, agentIds)));
  return new Map(rows.map((row) => [row.id, row.description]));
}

/**
 * The agents of the caller's workspace whose name starts with `prefix`, any case: who a search's `from:` names. Only
 * ids: what is found with them is limited by the Rooms the caller reads, never by this.
 */
export async function findAgentIdsNamed(db: Db | Tx, auth: AuthContext, prefix: string): Promise<string[]> {
  const escaped = prefix.replace(/[\\%_]/g, (character) => `\\${character}`);
  const rows = await db
    .select({ id: agent.id })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), sql`${agent.name} ilike ${`${escaped}%`}`));
  return rows.map((row) => row.id);
}

/** ADR-0086: whether the agent is Agora's own, the workspace's Metis. */
export async function isAgoraAgent(db: Db | Tx, auth: AuthContext, agentId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId), eq(agent.origin, "agora")))
    .limit(1);
  return row !== undefined;
}

/** One version of the agent, by its number; `undefined` when the agent or the version is not in the workspace. */
export async function findAgentVersion(
  db: Db | Tx,
  auth: AuthContext,
  agentId: string,
  number: number,
): Promise<AgentVersionRecord | undefined> {
  const [row] = await db
    .select(versionColumns)
    .from(agentVersion)
    .where(
      and(
        inWorkspace(agentVersion.workspaceId, auth),
        eq(agentVersion.agentId, agentId),
        eq(agentVersion.number, number),
      ),
    )
    .limit(1);
  return row && asVersion(row);
}

/** Whether an active agent of the caller's workspace, other than `exceptAgentId`, has this name in any case. */
export async function isAgentNameTaken(
  db: Db | Tx,
  auth: AuthContext,
  name: string,
  exceptAgentId?: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(
      and(
        inWorkspace(agent.workspaceId, auth),
        eq(agent.status, "active"),
        eq(agent.origin, "workspace"),
        sql`lower(${agent.name}) = lower(${name})`,
        exceptAgentId === undefined ? undefined : ne(agent.id, exceptAgentId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Writes the agent and its version 1. Called in one transaction: each points at the other. */
export async function insertAgent(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; versionId: string; fields: AgentFields; now: Date; templateAgent?: string | undefined },
): Promise<void> {
  await tx.insert(agent).values({
    id: input.agentId,
    workspaceId: auth.workspaceId,
    name: input.fields.name,
    templateAgent: input.templateAgent ?? null,
    currentVersionId: input.versionId,
    createdBy: auth.userId,
    createdAt: input.now,
    status: "active",
  });
  await insertVersion(tx, auth, {
    agentId: input.agentId,
    versionId: input.versionId,
    number: 1,
    fields: input.fields,
    now: input.now,
  });
}

/** Writes a version; it is never changed afterwards (a trigger refuses it). */
export async function insertVersion(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; versionId: string; number: number; fields: AgentFields; now: Date },
): Promise<void> {
  const { toolIds: _, ...fields } = input.fields;
  await tx.insert(agentVersion).values({
    id: input.versionId,
    workspaceId: auth.workspaceId,
    agentId: input.agentId,
    number: input.number,
    ...fields,
    createdBy: auth.userId,
    createdAt: input.now,
  });
}

/** Points the agent at a new version, and at the name it has. */
export async function setCurrentVersion(
  tx: Tx,
  auth: AuthContext,
  agentId: string,
  input: { versionId: string; name: string },
): Promise<void> {
  await tx
    .update(agent)
    .set({ currentVersionId: input.versionId, name: input.name })
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId)));
}

/** Archives the agent, or restores it with `null`. Its links to Rooms are not touched (#16). */
export async function setArchived(tx: Tx, auth: AuthContext, agentId: string, archivedAt: Date | null): Promise<void> {
  await tx
    .update(agent)
    .set(archivedAt === null ? { status: "active", archivedAt: null } : { status: "archived", archivedAt })
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId)));
}

/** How many agents of the caller's workspace are not archived: the source of the "active agents" metric. */
export async function countActiveAgents(db: Db | Tx, auth: AuthContext): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.status, "active"), eq(agent.origin, "workspace")));
  return row?.n ?? 0;
}

// The unique index of migration 0006 that keeps one active agent per name in a workspace.
const NAME_CONSTRAINT = "agent_workspace_id_name_active_key";

/** Whether `error` is the database refusing a second active agent with the same name. */
/** #1410 (ADR-0175): one active agent per template agent; another click wrote it at the same time. */
const TEMPLATE_AGENT_CONSTRAINT = "agent_workspace_id_template_agent_active_key";

export function isAgentNameConflict(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "constraint" in cause &&
    (cause.constraint === NAME_CONSTRAINT || cause.constraint === TEMPLATE_AGENT_CONSTRAINT)
  );
}

/** One version of an agent of the caller's workspace, by its id; `undefined` when it is not in the workspace. */
export async function findAgentVersionById(
  db: Db | Tx,
  auth: AuthContext,
  versionId: string,
): Promise<AgentVersionRecord | undefined> {
  const [row] = await db
    .select(versionColumns)
    .from(agentVersion)
    .where(and(inWorkspace(agentVersion.workspaceId, auth), eq(agentVersion.id, versionId)))
    .limit(1);
  return row && asVersion(row);
}

/** ADR-0086: database uniqueness serializes the first Metis requests from different conversations. */
export async function ensureMetisRecord(
  tx: Tx,
  auth: AuthContext,
  input: {
    agentId: string;
    versionId: string;
    fields: AgentFields;
    now: Date;
  },
): Promise<AgentRecord> {
  const [inserted] = await tx
    .insert(agent)
    .values({
      id: input.agentId,
      workspaceId: auth.workspaceId,
      name: "Metis",
      origin: "agora",
      currentVersionId: input.versionId,
      createdBy: auth.userId,
      createdAt: input.now,
      status: "active",
    })
    .onConflictDoNothing()
    .returning({ id: agent.id });
  if (inserted) {
    await insertVersion(tx, auth, { ...input, number: 1 });
    return findWrittenAgentRecord(tx, auth, inserted.id);
  }
  // #757: `NO KEY UPDATE`, as `lockAgentRecord`. The insert above conflicted with this row, and agents are never deleted.
  const [existing] = await tx
    .select({ id: agent.id })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.origin, "agora")))
    .for("no key update");
  const current = await findWrittenAgentRecord(tx, auth, mustExist(existing).id);
  const { fields } = input;
  if (
    current.current.name === fields.name &&
    current.current.description === fields.description &&
    current.current.instructions === fields.instructions &&
    current.current.model === fields.model &&
    // #1292: a Metis from before #1292 keeps the way it runs on until its model changes.
    (current.current.modelAccess === null || current.current.modelAccess === (fields.modelAccess ?? null))
  )
    return current;
  await insertVersion(tx, auth, { ...input, agentId: current.id, number: current.current.number + 1 });
  await setCurrentVersion(tx, auth, current.id, { versionId: input.versionId, name: fields.name });
  return findWrittenAgentRecord(tx, auth, current.id);
}

/** #950: what the workspace switched off and its default model; nothing switched off and no default before a save. */
export type ModelChoice = { disabledProviders: string[]; disabledModels: string[]; defaultModel: string | null };

export async function findModelChoice(db: Db | Tx, auth: AuthContext): Promise<ModelChoice> {
  const [row] = await db
    .select({
      disabledProviders: modelSetting.disabledProviders,
      disabledModels: modelSetting.disabledModels,
      defaultModel: modelSetting.defaultModel,
    })
    .from(modelSetting)
    .where(inWorkspace(modelSetting.workspaceId, auth));
  return row ?? { disabledProviders: [], disabledModels: [], defaultModel: null };
}

/** Writes the workspace's choice over the one it had, in its single row. */
export async function saveModelChoice(
  db: Db | Tx,
  auth: AuthContext,
  input: { id: string; choice: ModelChoice; now: Date },
): Promise<void> {
  const { choice, now } = input;
  await db
    .insert(modelSetting)
    .values({ id: input.id, workspaceId: auth.workspaceId, ...choice, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: modelSetting.workspaceId, set: { ...choice, updatedAt: now } });
}

/**
 * #1043 (F8): the agent a calendar invite was sent to, by the last 12 hex digits of its id, which its invite address
 * carries, in whatever workspace: an email names no workspace, and the address is all it has. Archived agents are
 * left out. The caller checks the name in the address too, and that the organizer is a person of that workspace.
 */
export async function dangerouslyFindAgentsByIdSuffix(
  db: Db,
  suffix: string,
): Promise<Array<{ id: string; workspaceId: string; name: string }>> {
  if (!/^[0-9a-f]{12}$/.test(suffix)) return [];
  return db
    .select({ id: agent.id, workspaceId: agent.workspaceId, name: agent.name })
    .from(agent)
    .where(and(sql`right(${agent.id}::text, 12) = ${suffix}`, ne(agent.status, "archived")))
    .limit(5);
}

/** Launch pack: the active agent of the workspace with this name, which a team template finds already written. */
/** #1410 (ADR-0175): the active agent written for a team template's agent, and its name now, (`<template>.<key>`), whatever its name. */
export async function findActiveTemplateAgent(
  db: Db | Tx,
  auth: AuthContext,
  templateAgent: string,
): Promise<{ id: string; name: string } | undefined> {
  const [row] = await db
    .select({ id: agent.id, name: agent.name })
    .from(agent)
    .where(
      and(inWorkspace(agent.workspaceId, auth), eq(agent.status, "active"), eq(agent.templateAgent, templateAgent)),
    );
  return row;
}

/** #1410 (ADR-0175): the names, in lower case, of the workspace's active agents that start with `prefix`. */
export async function findActiveAgentNamesStartingWith(
  db: Db | Tx,
  auth: AuthContext,
  prefix: string,
): Promise<Set<string>> {
  const escaped = prefix.replace(/[\\%_]/g, (character) => `\\${character}`);
  const rows = await db
    .select({ name: agent.name })
    .from(agent)
    .where(
      and(
        inWorkspace(agent.workspaceId, auth),
        eq(agent.status, "active"),
        eq(agent.origin, "workspace"),
        sql`${agent.name} ilike ${`${escaped}%`}`,
      ),
    );
  return new Set(rows.map((row) => row.name.toLowerCase()));
}

/**
 * #1410 (ADR-0175): an archived template agent being restored lets go of its template identity when another active agent
 * took it in the meantime (the template was applied again): it comes back as an ordinary agent, and the one active agent
 * per identity stays the replacement.
 */
export async function releaseTakenTemplateAgent(tx: Tx, auth: AuthContext, agentId: string): Promise<void> {
  await tx
    .update(agent)
    .set({ templateAgent: null })
    .where(
      and(
        inWorkspace(agent.workspaceId, auth),
        eq(agent.id, agentId),
        sql`exists (select 1 from ${agent} as holder where holder.workspace_id = ${agent.workspaceId}
          and holder.template_agent = ${agent.templateAgent} and holder.status = 'active' and holder.id <> ${agent.id})`,
      ),
    );
}

/** ADR-0169: who talks to an agent in a personal conversation, as its row keeps it. */
export type TalkAudienceKind = "workspace" | "chosen";

const asTalkAudience = (value: string): TalkAudienceKind => {
  if (value === "workspace" || value === "chosen") return value;
  throw new Error(`agent.talk_audience has an unknown value: ${value}`);
};

/** ADR-0169: the audience kinds of these agents of the caller's workspace; an id not in it is left out. */
export async function findTalkAudiences(
  db: Db | Tx,
  auth: AuthContext,
  agentIds: readonly string[],
): Promise<Map<string, TalkAudienceKind>> {
  if (agentIds.length === 0) return new Map();
  const rows = await db
    .select({ id: agent.id, talkAudience: agent.talkAudience })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), inArray(agent.id, [...agentIds])));
  return new Map(rows.map((row) => [row.id, asTalkAudience(row.talkAudience)]));
}

/** ADR-0169: sets the audience kind of the agent, which the caller holds locked (`lockAgentRecord`). */
export async function updateTalkAudience(
  tx: Tx,
  auth: AuthContext,
  agentId: string,
  kind: TalkAudienceKind,
): Promise<void> {
  await tx
    .update(agent)
    .set({ talkAudience: kind })
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.id, agentId)));
}
