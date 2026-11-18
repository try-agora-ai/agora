import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { governanceGroup, workspaceGroup, workspaceGroupMember } from "./library.schema.ts";

/** The Governance option a group is chosen for (#996): "Who can create agents" or "Who can create Skills". */
export type GovernanceSubject = "agents" | "skills";

/** The audit action of each option's change (#996). */
export const CREATION_CHANGED = {
  agents: "workspace.agent_creation_changed",
  skills: "workspace.skill_creation_changed",
} as const satisfies Record<GovernanceSubject, string>;

const asSubject = (subject: string): GovernanceSubject => (subject === "skills" ? "skills" : "agents");

// ADR-0024 and ADR-0105: a choice counts while it and its group are active; a removed group stops counting at once.
const activeChoice = (auth: AuthContext) =>
  and(
    inWorkspace(governanceGroup.workspaceId, auth),
    eq(governanceGroup.status, "active"),
    eq(workspaceGroup.status, "active"),
  );
const ofChosenGroup = and(
  eq(workspaceGroup.workspaceId, governanceGroup.workspaceId),
  eq(workspaceGroup.id, governanceGroup.groupId),
);

/** The active groups chosen for each Governance option of the caller's workspace, by name. */
export async function listGovernanceGroups(
  db: Db | Tx,
  auth: AuthContext,
): Promise<Array<{ subject: GovernanceSubject; id: string; name: string }>> {
  const rows = await db
    .select({ subject: governanceGroup.subject, id: workspaceGroup.id, name: workspaceGroup.name })
    .from(governanceGroup)
    .innerJoin(workspaceGroup, ofChosenGroup)
    .where(activeChoice(auth))
    .orderBy(asc(workspaceGroup.name), asc(workspaceGroup.id));
  return rows.map((row) => ({ ...row, subject: asSubject(row.subject) }));
}

/** The options whose chosen groups `userId` is in now, through an active membership of an active group. */
export async function findGovernanceSubjectsOf(
  db: Db | Tx,
  auth: AuthContext,
  userId: string,
): Promise<Set<GovernanceSubject>> {
  const rows = await db
    .selectDistinct({ subject: governanceGroup.subject })
    .from(governanceGroup)
    .innerJoin(workspaceGroup, ofChosenGroup)
    .innerJoin(
      workspaceGroupMember,
      and(
        eq(workspaceGroupMember.workspaceId, governanceGroup.workspaceId),
        eq(workspaceGroupMember.groupId, governanceGroup.groupId),
        eq(workspaceGroupMember.status, "active"),
      ),
    )
    .where(and(activeChoice(auth), eq(workspaceGroupMember.userId, userId)));
  return new Set(rows.map((row) => asSubject(row.subject)));
}

/** #1115: the people in an active group chosen for "Who can create agents", through an active membership. */
export async function listAgentGroupMembers(db: Db | Tx, auth: AuthContext): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ userId: workspaceGroupMember.userId })
    .from(governanceGroup)
    .innerJoin(workspaceGroup, ofChosenGroup)
    .innerJoin(
      workspaceGroupMember,
      and(
        eq(workspaceGroupMember.workspaceId, governanceGroup.workspaceId),
        eq(workspaceGroupMember.groupId, governanceGroup.groupId),
        eq(workspaceGroupMember.status, "active"),
      ),
    )
    .where(and(activeChoice(auth), eq(governanceGroup.subject, "agents")));
  return new Set(rows.map((row) => row.userId));
}

/** Which of `groupIds` are active groups of the caller's workspace. */
export async function findActiveGroupIds(db: Db | Tx, auth: AuthContext, groupIds: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ id: workspaceGroup.id })
    .from(workspaceGroup)
    .where(
      and(
        inWorkspace(workspaceGroup.workspaceId, auth),
        eq(workspaceGroup.status, "active"),
        inArray(workspaceGroup.id, groupIds),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * Makes `groupIds` the groups chosen for `subject`: marks the choices left out removed (ADR-0024) and adds the new
 * ones. The caller holds the workspace row `FOR NO KEY UPDATE`, which every change of a group waits for (ADR-0105).
 */
export async function replaceGovernanceGroups(
  tx: Tx,
  auth: AuthContext,
  subject: GovernanceSubject,
  groupIds: string[],
  now: Date,
): Promise<void> {
  const ofSubject = and(
    inWorkspace(governanceGroup.workspaceId, auth),
    eq(governanceGroup.subject, subject),
    eq(governanceGroup.status, "active"),
  );
  // Drizzle reads `not in ()` of an empty list as true: every choice of the subject is removed.
  await tx
    .update(governanceGroup)
    .set({ status: "removed", removedAt: now })
    .where(and(ofSubject, notInArray(governanceGroup.groupId, groupIds)));
  const current = await tx.select({ groupId: governanceGroup.groupId }).from(governanceGroup).where(ofSubject);
  const chosen = new Set(current.map((row) => row.groupId));
  const added = [...new Set(groupIds)].filter((groupId) => !chosen.has(groupId));
  if (added.length === 0) return;
  await tx.insert(governanceGroup).values(
    added.map((groupId) => ({
      id: uuidv7(now),
      workspaceId: auth.workspaceId,
      subject,
      groupId,
      chosenBy: auth.userId,
      createdAt: now,
      status: "active",
    })),
  );
}

/**
 * #996: takes a group being removed out of the Governance options (ADR-0024: the choices are marked), after the group
 * itself was marked. Returns the options it left without any active group, which then read as `owners`.
 */
export async function removeGroupFromGovernance(
  tx: Tx,
  auth: AuthContext,
  groupId: string,
  now: Date,
): Promise<GovernanceSubject[]> {
  const removed = await tx
    .update(governanceGroup)
    .set({ status: "removed", removedAt: now })
    .where(
      and(
        inWorkspace(governanceGroup.workspaceId, auth),
        eq(governanceGroup.groupId, groupId),
        eq(governanceGroup.status, "active"),
      ),
    )
    .returning({ subject: governanceGroup.subject });
  const left = new Set((await listGovernanceGroups(tx, auth)).map((group) => group.subject));
  return removed.map((row) => asSubject(row.subject)).filter((subject) => !left.has(subject));
}
