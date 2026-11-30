import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { AuthContext, WorkspaceRole, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { user, workspace, workspaceMember } from "./identity.schema.ts";

type Membership = { workspaceId: string; role: WorkspaceRole };

// Soft delete (ADR-0024): a person removed from a workspace is no longer in it.
const isActive = eq(workspaceMember.status, "active");

const asRole = (role: string): WorkspaceRole => {
  // The check constraint on workspace_member.role allows only these three (ADR-0107).
  // Stryker disable next-line ConditionalExpression: the check constraint on the column keeps any other value out, so the throw below is never reached.
  if (role === "owner" || role === "manager" || role === "member") return role;
  throw new Error(`workspace_member.role has an unknown value: ${role}`);
};

/**
 * The workspace a person belongs to, looked up by the person alone. It crosses workspaces on purpose: it runs
 * when a session opens, or is read without a workspace, before there is a workspace to filter by.
 */
export async function dangerouslyFindMembershipOfUser(db: Db, userId: string): Promise<Membership | undefined> {
  const [row] = await db
    .select({ workspaceId: workspaceMember.workspaceId, role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.userId, userId), isActive))
    .limit(1);
  return row && { workspaceId: row.workspaceId, role: asRole(row.role) };
}

/**
 * The person's membership in the workspace a session points to. It is how an `AuthContext` is built, so it
 * takes the workspace explicitly instead of from one.
 */
export async function findMembershipInWorkspace(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<Membership | undefined> {
  const [row] = await db
    .select({ workspaceId: workspaceMember.workspaceId, role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId), isActive))
    .limit(1);
  return row && { workspaceId: row.workspaceId, role: asRole(row.role) };
}

export type WorkspaceView = { id: string; name: string; slug: string };

/** Writes the workspace of `auth`, which the caller made up for the workspace being created. */
export async function insertWorkspace(
  tx: Tx,
  auth: AuthContext,
  values: { name: string; slug: string },
): Promise<void> {
  await tx.insert(workspace).values({ id: auth.workspaceId, ...values });
}

export async function findWorkspace(
  db: Db,
  auth: WorkspaceScope,
  workspaceId: string,
): Promise<WorkspaceView | undefined> {
  const [row] = await db
    .select({ id: workspace.id, name: workspace.name, slug: workspace.slug })
    .from(workspace)
    .where(and(inWorkspace(workspace.id, auth), eq(workspace.id, workspaceId)))
    .limit(1);
  return row;
}

/** The names of people of the caller's workspace, by user id. A person of another workspace, or removed, is left out. */
export async function findPeopleNames(db: Db | Tx, auth: AuthContext, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), inArray(workspaceMember.userId, userIds), isActive));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * The names of people who are or were in the caller's workspace. The audit log and the context of a run read it:
 * who did or wrote something stays known after they leave (ADR-0024).
 */
export async function findPeopleNamesEverInWorkspace(
  db: Db | Tx,
  auth: WorkspaceScope,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), inArray(workspaceMember.userId, userIds)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export type Person = { id: string; name: string; email: string };

/** Every person of the caller's workspace, by name. A removed person is left out (ADR-0024). */
export async function listPeople(db: Db, auth: AuthContext): Promise<Person[]> {
  return db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), isActive))
    .orderBy(asc(user.name), asc(user.id));
}

/** #303: the Owners of the caller's workspace now, by name: who an access request is emailed to. */
export async function listOwners(db: Db | Tx, auth: AuthContext): Promise<Person[]> {
  return db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(inWorkspace(workspaceMember.workspaceId, auth), isActive, eq(workspaceMember.role, "owner")))
    .orderBy(asc(user.name), asc(user.id));
}

type PersonInWorkspace = { id: string; name: string; email: string; workspaceName: string | null };

/**
 * Every person and the workspace they belong to, across workspaces on purpose: only the sign-in without a
 * provider reads it, on a local machine, to list who one can sign in as (#133). A person removed from their
 * workspace is listed without one (ADR-0024).
 */
export async function dangerouslyListPeople(db: Db): Promise<PersonInWorkspace[]> {
  return db
    .select({ id: user.id, name: user.name, email: user.email, workspaceName: workspace.name })
    .from(user)
    .leftJoin(workspaceMember, and(eq(workspaceMember.userId, user.id), isActive))
    .leftJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .orderBy(sql`${workspace.name} asc nulls last`, asc(user.name));
}

/** ADR-0116: read under a shared workspace lock before the Room lock when admitting memory. */
export async function readWorkspaceRoomMemory(db: Db | Tx, auth: WorkspaceScope) {
  const [row] = await db
    .select({ enabled: workspace.roomMemoryEnabled })
    .from(workspace)
    .where(inWorkspace(workspace.id, auth));
  return row?.enabled ?? false;
}

export async function holdWorkspaceRoomMemory(tx: Tx, auth: WorkspaceScope) {
  const [row] = await tx
    .select({ enabled: workspace.roomMemoryEnabled })
    .from(workspace)
    .where(inWorkspace(workspace.id, auth))
    .for("share");
  return row?.enabled ?? false;
}

/** #1412 (ADR-0172): the Owner names the workspace again in the first run's workspace step. */
export async function updateWorkspaceName(db: Db | Tx, auth: AuthContext, name: string): Promise<void> {
  await db.update(workspace).set({ name }).where(inWorkspace(workspace.id, auth));
}

export async function updateWorkspaceRoomMemory(tx: Tx, auth: AuthContext, enabled: boolean) {
  await tx.update(workspace).set({ roomMemoryEnabled: enabled }).where(inWorkspace(workspace.id, auth));
}

/**
 * #1080: names a person whose sign-in gave no name. `unnamed` is the blank name the caller read and judged absent;
 * the row changes only while it still holds it, so the rule of what is blank lives in one place (`accept-invite.ts`)
 * and a name given meanwhile is kept. Global, as the `user` row is (ADR-0020).
 */
export async function nameUnnamedUser(tx: Tx, userId: string, unnamed: string, name: string): Promise<void> {
  await tx
    .update(user)
    .set({ name, updatedAt: sql`now()` })
    .where(and(eq(user.id, userId), eq(user.name, unnamed)));
}

/**
 * #1080 keeps the first access as it was: a person who creates a workspace with an account without a name is named by
 * the local part of their address, until a screen asks it there too. Only the invite asks it today.
 */
export async function nameUnnamedUserByEmail(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(user)
    .set({ name: sql`split_part(${user.email}, '@', 1)`, updatedAt: sql`now()` })
    // Blank or whitespace, as `accept-invite.ts` judges a name absent.
    .where(and(eq(user.id, userId), sql`${user.name} ~ '^[[:space:]]*$'`));
}
