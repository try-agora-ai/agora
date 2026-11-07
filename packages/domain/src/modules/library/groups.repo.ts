import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { workspaceGroup } from "./library.schema.ts";

export type GroupRecord = { id: string; name: string; createdAt: Date };

const NAME_CONSTRAINT = "workspace_group_workspace_id_name_active_key";
const groupColumns = { id: workspaceGroup.id, name: workspaceGroup.name, createdAt: workspaceGroup.createdAt };
const activeGroup = (auth: AuthContext) =>
  and(inWorkspace(workspaceGroup.workspaceId, auth), eq(workspaceGroup.status, "active"));

export async function insertGroup(tx: Tx, auth: AuthContext, values: { id: string; name: string; now: Date }) {
  await tx.insert(workspaceGroup).values({
    id: values.id,
    workspaceId: auth.workspaceId,
    name: values.name,
    createdBy: auth.userId,
    createdAt: values.now,
    status: "active",
  });
}

/** Whether an active group of the workspace already has the name, in any case; `exceptId` is the group renamed. */
export async function isGroupNameTaken(db: Db | Tx, auth: AuthContext, name: string, exceptId?: string) {
  const [row] = await db
    .select({ id: workspaceGroup.id })
    .from(workspaceGroup)
    .where(
      and(
        activeGroup(auth),
        sql`lower(${workspaceGroup.name}) = lower(${name})`,
        exceptId === undefined ? undefined : ne(workspaceGroup.id, exceptId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The unique index refused the name: two creations or renames with the same name raced. Drizzle wraps Postgres's error. */
export function isGroupNameConflict(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Object && Reflect.get(cause, "constraint") === NAME_CONSTRAINT;
}

/**
 * ADR-0105: the active group, its row held `FOR UPDATE` until the transaction ends. Every change of the group, of who
 * is in it or of its grants takes it right after the workspace's row, so what it reads of the group stays as it is
 * until it commits.
 */
export async function lockGroup(tx: Tx, auth: AuthContext, groupId: string): Promise<GroupRecord | undefined> {
  const [row] = await tx
    .select(groupColumns)
    .from(workspaceGroup)
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)))
    .for("update");
  return row;
}

/** The active groups of the workspace, by name. */
export async function listGroupRecords(db: Db | Tx, auth: AuthContext): Promise<GroupRecord[]> {
  return db
    .select(groupColumns)
    .from(workspaceGroup)
    .where(activeGroup(auth))
    .orderBy(asc(sql`lower(${workspaceGroup.name})`), asc(workspaceGroup.id));
}

export async function setGroupName(tx: Tx, auth: AuthContext, groupId: string, name: string): Promise<void> {
  await tx
    .update(workspaceGroup)
    .set({ name })
    .where(and(activeGroup(auth), eq(workspaceGroup.id, groupId)));
}
