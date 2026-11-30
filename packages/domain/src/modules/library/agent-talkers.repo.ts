import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { agentTalker, workspaceGroup, workspaceGroupMember } from "./library.schema.ts";

/** ADR-0169: the people and the active groups chosen to talk to an agent. */
export type Talkers = { userIds: string[]; groupIds: string[] };

const activeTalker = (auth: AuthContext) =>
  and(inWorkspace(agentTalker.workspaceId, auth), eq(agentTalker.status, "active"));

/**
 * ADR-0169: who was chosen to talk to each of these agents: the people, and the groups still active (a removed group
 * stops counting at once, as in Governance). An agent with nobody chosen gets empty lists.
 */
export async function listTalkers(
  db: Db | Tx,
  auth: AuthContext,
  agentIds: readonly string[],
): Promise<Map<string, Talkers>> {
  const talkers = new Map<string, Talkers>(agentIds.map((id) => [id, { userIds: [], groupIds: [] }]));
  if (agentIds.length === 0) return talkers;
  const people = await db
    .select({ agentId: agentTalker.agentId, userId: agentTalker.userId })
    .from(agentTalker)
    .where(and(activeTalker(auth), inArray(agentTalker.agentId, [...agentIds]), isNotNull(agentTalker.userId)));
  const groups = await db
    .select({ agentId: agentTalker.agentId, groupId: agentTalker.groupId })
    .from(agentTalker)
    .innerJoin(
      workspaceGroup,
      and(
        eq(workspaceGroup.workspaceId, agentTalker.workspaceId),
        eq(workspaceGroup.id, agentTalker.groupId),
        eq(workspaceGroup.status, "active"),
      ),
    )
    .where(and(activeTalker(auth), inArray(agentTalker.agentId, [...agentIds])));
  for (const row of people) if (row.userId !== null) talkers.get(row.agentId)?.userIds.push(row.userId);
  for (const row of groups) if (row.groupId !== null) talkers.get(row.agentId)?.groupIds.push(row.groupId);
  return talkers;
}

/** ADR-0169: the active groups the person is in now, through an active membership. */
export async function findGroupIdsOfPerson(db: Db | Tx, auth: AuthContext, userId: string): Promise<string[]> {
  const rows = await db
    .select({ groupId: workspaceGroupMember.groupId })
    .from(workspaceGroupMember)
    .innerJoin(
      workspaceGroup,
      and(
        eq(workspaceGroup.workspaceId, workspaceGroupMember.workspaceId),
        eq(workspaceGroup.id, workspaceGroupMember.groupId),
        eq(workspaceGroup.status, "active"),
      ),
    )
    .where(
      and(
        inWorkspace(workspaceGroupMember.workspaceId, auth),
        eq(workspaceGroupMember.userId, userId),
        eq(workspaceGroupMember.status, "active"),
      ),
    );
  return rows.map((row) => row.groupId);
}

/**
 * ADR-0169: makes `talkers` the people and groups chosen for the agent: the choices left out are marked removed
 * (ADR-0024) and the new ones added. The caller holds the agent's row locked, so two changes take turns.
 */
export async function replaceTalkers(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; talkers: Talkers; now: Date },
): Promise<void> {
  const current = await tx
    .select({ id: agentTalker.id, userId: agentTalker.userId, groupId: agentTalker.groupId })
    .from(agentTalker)
    .where(and(activeTalker(auth), eq(agentTalker.agentId, input.agentId)));
  const keep = (row: { userId: string | null; groupId: string | null }) =>
    row.userId !== null
      ? input.talkers.userIds.includes(row.userId)
      : input.talkers.groupIds.includes(row.groupId ?? "");
  const removed = current.filter((row) => !keep(row)).map((row) => row.id);
  if (removed.length > 0)
    await tx
      .update(agentTalker)
      .set({ status: "removed", removedAt: input.now })
      .where(and(activeTalker(auth), inArray(agentTalker.id, removed)));
  const has = (key: "userId" | "groupId", id: string) => current.some((row) => row[key] === id);
  const added = [
    ...input.talkers.userIds.filter((id) => !has("userId", id)).map((userId) => ({ userId, groupId: null })),
    ...input.talkers.groupIds.filter((id) => !has("groupId", id)).map((groupId) => ({ userId: null, groupId })),
  ];
  if (added.length === 0) return;
  await tx.insert(agentTalker).values(
    added.map((subject) => ({
      id: uuidv7(input.now),
      workspaceId: auth.workspaceId,
      agentId: input.agentId,
      ...subject,
      chosenBy: auth.userId,
      createdAt: input.now,
      status: "active",
    })),
  );
}

/**
 * ADR-0169: holds `FOR SHARE`, by id, the active groups chosen for the agent, which every change of who is in a group
 * takes `FOR UPDATE` right after the workspace's row (ADR-0105): a person leaving a chosen group waits for, or is seen
 * by, a write that decides on the audience.
 */
export async function holdTalkerGroups(tx: Tx, auth: AuthContext, agentId: string): Promise<void> {
  const chosen = await tx
    .select({ groupId: agentTalker.groupId })
    .from(agentTalker)
    .where(and(activeTalker(auth), eq(agentTalker.agentId, agentId), isNotNull(agentTalker.groupId)));
  const ids = chosen.flatMap((row) => (row.groupId === null ? [] : [row.groupId])).sort();
  if (ids.length === 0) return;
  await tx
    .select({ id: workspaceGroup.id })
    .from(workspaceGroup)
    .where(and(inWorkspace(workspaceGroup.workspaceId, auth), inArray(workspaceGroup.id, ids)))
    .orderBy(workspaceGroup.id)
    .for("share");
}
