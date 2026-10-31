import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { agent } from "../agents/index.ts";
import { agentVersionSkill, skill, skillVersion, skillVersionCollection, skillVersionTool } from "./library.schema.ts";

/** What a version of a Skill says, as the contract takes it (`SkillBody`), with the resources by bare id. */
export type SkillFields = {
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
  collectionIds: string[];
  toolIds: string[];
};

export type SkillVersionRecord = SkillFields & { id: string; number: number; createdBy: string; createdAt: Date };

export type SkillRecord = {
  id: string;
  name: string;
  status: "active" | "archived";
  createdBy: string;
  current: SkillVersionRecord;
};

const NAME_CONSTRAINT = "skill_workspace_id_name_active_key";

const skillColumns = {
  id: skill.id,
  name: skill.name,
  status: skill.status,
  createdBy: skill.createdBy,
  versionId: skillVersion.id,
  number: skillVersion.number,
  versionName: skillVersion.name,
  description: skillVersion.description,
  whenToUse: skillVersion.whenToUse,
  instructions: skillVersion.instructions,
  editedBy: skillVersion.createdBy,
  editedAt: skillVersion.createdAt,
};

/** The Skills of the caller's workspace that match `where`, each with its current version and its resources. */
async function readSkills(db: Db | Tx, auth: AuthContext, where = sql`true`): Promise<SkillRecord[]> {
  const rows = await db
    .select(skillColumns)
    .from(skill)
    .innerJoin(skillVersion, and(eq(skillVersion.skillId, skill.id), eq(skillVersion.id, skill.currentVersionId)))
    .where(and(inWorkspace(skill.workspaceId, auth), where))
    .orderBy(asc(sql`lower(${skill.name})`), asc(skill.id));
  const versionIds = rows.map((row) => row.versionId);
  const resources = new Map<string, { collectionIds: string[]; toolIds: string[] }>(
    versionIds.map((id) => [id, { collectionIds: [], toolIds: [] }]),
  );
  if (versionIds.length > 0) {
    const collections = await db
      .select({ versionId: skillVersionCollection.skillVersionId, id: skillVersionCollection.collectionId })
      .from(skillVersionCollection)
      .where(
        and(
          inWorkspace(skillVersionCollection.workspaceId, auth),
          inArray(skillVersionCollection.skillVersionId, versionIds),
        ),
      )
      .orderBy(asc(skillVersionCollection.collectionId));
    const tools = await db
      .select({ versionId: skillVersionTool.skillVersionId, id: skillVersionTool.toolId })
      .from(skillVersionTool)
      .where(and(inWorkspace(skillVersionTool.workspaceId, auth), inArray(skillVersionTool.skillVersionId, versionIds)))
      .orderBy(asc(skillVersionTool.toolId));
    for (const row of collections) resources.get(row.versionId)?.collectionIds.push(row.id);
    for (const row of tools) resources.get(row.versionId)?.toolIds.push(row.id);
  }
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status === "archived" ? "archived" : "active",
    createdBy: row.createdBy,
    current: {
      id: row.versionId,
      number: row.number,
      name: row.versionName,
      description: row.description,
      whenToUse: row.whenToUse,
      instructions: row.instructions,
      createdBy: row.editedBy,
      createdAt: row.editedAt,
      collectionIds: resources.get(row.versionId)?.collectionIds ?? [],
      toolIds: resources.get(row.versionId)?.toolIds ?? [],
    },
  }));
}

/** Every Skill of the caller's workspace, archived ones included, by name. */
export function listSkillRecords(db: Db | Tx, auth: AuthContext): Promise<SkillRecord[]> {
  return readSkills(db, auth);
}

/** The Skills of the caller's workspace among `skillIds`, archived ones included; another workspace's are left out. */
export function findSkillRecords(db: Db | Tx, auth: AuthContext, skillIds: string[]): Promise<SkillRecord[]> {
  if (skillIds.length === 0) return Promise.resolve([]);
  return readSkills(db, auth, inArray(skill.id, skillIds));
}

export async function findSkillRecord(
  db: Db | Tx,
  auth: AuthContext,
  skillId: string,
): Promise<SkillRecord | undefined> {
  const [record] = await readSkills(db, auth, eq(skill.id, skillId));
  return record;
}

/** The Skill, its row locked until the transaction ends: two edits take turns and number their versions in order. */
export async function lockSkillRecord(tx: Tx, auth: AuthContext, skillId: string): Promise<SkillRecord | undefined> {
  await tx
    .select({ id: skill.id })
    .from(skill)
    .where(and(inWorkspace(skill.workspaceId, auth), eq(skill.id, skillId)))
    .for("update");
  return findSkillRecord(tx, auth, skillId);
}

/** Whether an active Skill other than `exceptSkillId` has the name, in any capitals. */
export async function isSkillNameTaken(
  db: Db | Tx,
  auth: AuthContext,
  name: string,
  exceptSkillId?: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: skill.id })
    .from(skill)
    .where(
      and(
        inWorkspace(skill.workspaceId, auth),
        eq(skill.status, "active"),
        sql`lower(${skill.name}) = lower(${name})`,
        ...(exceptSkillId === undefined ? [] : [ne(skill.id, exceptSkillId)]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Whether `error` is the unique index of the active names refusing an insert or update. */
export function isSkillNameConflict(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "constraint" in cause && cause.constraint === NAME_CONSTRAINT;
}

/** Writes a version of the Skill with its Collections and Tools; a trigger refuses any later change. */
export async function insertSkillVersion(
  tx: Tx,
  auth: AuthContext,
  input: { skillId: string; versionId: string; number: number; fields: SkillFields; now: Date },
): Promise<void> {
  const { skillId, versionId, fields, now } = input;
  const workspaceId = auth.workspaceId;
  await tx.insert(skillVersion).values({
    id: versionId,
    workspaceId,
    skillId,
    number: input.number,
    name: fields.name,
    description: fields.description,
    whenToUse: fields.whenToUse,
    instructions: fields.instructions,
    createdBy: auth.userId,
    createdAt: now,
  });
  if (fields.collectionIds.length > 0) {
    await tx.insert(skillVersionCollection).values(
      fields.collectionIds.map((collectionId) => ({
        id: uuidv7(now),
        workspaceId,
        skillId,
        skillVersionId: versionId,
        collectionId,
        createdAt: now,
      })),
    );
  }
  if (fields.toolIds.length > 0) {
    await tx.insert(skillVersionTool).values(
      fields.toolIds.map((toolId) => ({
        id: uuidv7(now),
        workspaceId,
        skillId,
        skillVersionId: versionId,
        toolId,
        createdAt: now,
      })),
    );
  }
}

/** A new Skill and its version 1; the foreign key between them is checked at commit (migration 0038). */
export async function insertSkill(
  tx: Tx,
  auth: AuthContext,
  input: { skillId: string; versionId: string; fields: SkillFields; now: Date },
): Promise<void> {
  await tx.insert(skill).values({
    id: input.skillId,
    workspaceId: auth.workspaceId,
    name: input.fields.name,
    currentVersionId: input.versionId,
    createdBy: auth.userId,
    createdAt: input.now,
    status: "active",
  });
  await insertSkillVersion(tx, auth, { ...input, number: 1 });
}

export async function setSkillCurrentVersion(
  tx: Tx,
  auth: AuthContext,
  skillId: string,
  current: { versionId: string; name: string },
): Promise<void> {
  await tx
    .update(skill)
    .set({ currentVersionId: current.versionId, name: current.name })
    .where(and(inWorkspace(skill.workspaceId, auth), eq(skill.id, skillId)));
}

/** Archives the Skill at `at`, or restores it with `null`. */
export async function setSkillArchived(tx: Tx, auth: AuthContext, skillId: string, at: Date | null): Promise<void> {
  await tx
    .update(skill)
    .set({ status: at === null ? "active" : "archived", archivedAt: at })
    .where(and(inWorkspace(skill.workspaceId, auth), eq(skill.id, skillId)));
}

/** The agents whose current version uses each of `skillIds`, by name: a Skill's "Used by". */
export async function listSkillUsers(
  db: Db | Tx,
  auth: AuthContext,
  skillIds: string[],
): Promise<Map<string, Array<{ id: string; name: string; archived: boolean }>>> {
  const users = new Map<string, Array<{ id: string; name: string; archived: boolean }>>();
  if (skillIds.length === 0) return users;
  const rows = await db
    .select({ skillId: agentVersionSkill.skillId, id: agent.id, name: agent.name, status: agent.status })
    .from(agentVersionSkill)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, agentVersionSkill.workspaceId),
        eq(agent.id, agentVersionSkill.agentId),
        eq(agent.currentVersionId, agentVersionSkill.agentVersionId),
      ),
    )
    .where(and(inWorkspace(agentVersionSkill.workspaceId, auth), inArray(agentVersionSkill.skillId, skillIds)))
    .orderBy(asc(sql`lower(${agent.name})`), asc(agent.id));
  for (const row of rows) {
    users.set(row.skillId, [
      ...(users.get(row.skillId) ?? []),
      { id: row.id, name: row.name, archived: row.status === "archived" },
    ]);
  }
  return users;
}

/** The Skills each of `versionIds` was given, archived ones included, by agent version. */
export async function listVersionSkillIds(
  db: Db | Tx,
  auth: AuthContext,
  versionIds: string[],
): Promise<Map<string, string[]>> {
  if (versionIds.length === 0) return new Map();
  const rows = await db
    .select({ versionId: agentVersionSkill.agentVersionId, skillId: agentVersionSkill.skillId })
    .from(agentVersionSkill)
    .where(and(inWorkspace(agentVersionSkill.workspaceId, auth), inArray(agentVersionSkill.agentVersionId, versionIds)))
    .orderBy(asc(agentVersionSkill.skillId));
  const byVersion = new Map<string, string[]>();
  for (const row of rows) byVersion.set(row.versionId, [...(byVersion.get(row.versionId) ?? []), row.skillId]);
  return byVersion;
}

/** Gives an agent version its Skills; a trigger refuses any later change. */
export async function insertVersionSkills(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; versionId: string; skillIds: string[]; now: Date },
): Promise<void> {
  if (input.skillIds.length === 0) return;
  await tx.insert(agentVersionSkill).values(
    input.skillIds.map((skillId) => ({
      id: uuidv7(input.now),
      workspaceId: auth.workspaceId,
      agentId: input.agentId,
      agentVersionId: input.versionId,
      skillId,
      createdAt: input.now,
    })),
  );
}
