import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, findActiveRoles, findPeopleNames, holdActiveRole } from "../identity/index.ts";
import { canManageGroups } from "../policy/index.ts";
import { insertAccessEntry, listRoomIdsOfPerson } from "../rooms/index.ts";
import { findRequiredCollectionIds } from "./entry-requirement.ts";
import { findGrantedCollectionIdsBesidesGroup, insertGroupGrants } from "./grants.repo.ts";
import { changeGroupAccess, type GroupNotFound, revokeGroupDerivedGrants } from "./group-access.ts";
import {
  findGroup,
  insertGroup,
  insertGroupMember,
  isGroupNameConflict,
  listGrantsOfGroup,
  listGroupMemberIds,
  listGroupRecords,
  listMembersOfGroups,
  lockGroup,
  markGroupGrantsRevoked,
  markGroupMembersRemoved,
  markGroupRemoved,
  setGroupName,
} from "./groups.repo.ts";
import { findCollectionNames, findOpenCollectionIds } from "./library.repo.ts";

type Forbidden = { code: "forbidden" };
type NameTaken = { code: "group_name_taken" };
type PersonNotFound = { code: "person_not_found" };

/** A group as Manage → People shows it: its people of the workspace now, by name. */
export type GroupView = { id: string; name: string; createdAt: Date; members: Array<{ id: string; name: string }> };

/** Who would lose what if the group were removed (ADR-0105), as the removal's confirmation shows it. */
export type GroupRemovalImpact = {
  people: Array<{ userId: string; name: string; collections: Array<{ id: string; name: string }>; roomCount: number }>;
  roomCount: number;
};

function logGroupChange(deps: Pick<Deps, "logger">, auth: AuthContext, msg: string, groupId: string, userId?: string) {
  // ADR-0014: ids only; a group's name, like a Collection's, stays out of the logs.
  deps.logger.info(msg, {
    groupId: toPublicId("group", groupId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    ...(userId === undefined ? {} : { subjectId: toPublicId("user", userId) }),
  });
}

/** The workspace's groups with their people, for whoever manages groups (ADR-0105). */
export async function listGroups(deps: Pick<Deps, "db">, auth: AuthContext): Promise<Result<GroupView[], Forbidden>> {
  if (!canManageGroups({ role: await findActiveRole(deps.db, auth, auth.userId) })) return err({ code: "forbidden" });
  const groups = await listGroupRecords(deps.db, auth);
  const members = await listMembersOfGroups(deps.db, auth);
  const names = await findPeopleNames(deps.db, auth, [...new Set([...members.values()].flat())]);
  return ok(
    groups.map((group) => ({
      ...group,
      // A person who left the workspace stays in the group without access (ADR-0024) and is not listed.
      members: (members.get(group.id) ?? [])
        .flatMap((id) => {
          const name = names.get(id);
          return name === undefined ? [] : [{ id, name }];
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    })),
  );
}

/**
 * An Owner names a new group, empty; `name` comes trimmed and within the contract's limits. A taken name is refused by
 * the unique index of the active names, the one answer under concurrency too, so there is no check before it.
 */
export async function createGroup(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { name: string },
): Promise<Result<GroupView, Forbidden | NameTaken>> {
  const now = deps.clock.now();
  const id = uuidv7(now);
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      if (!canManageGroups({ role: await holdActiveRole(tx, auth, auth.userId) }))
        return err({ code: "forbidden" as const });
      await insertGroup(tx, auth, { id, name: input.name, now });
      return ok({ id, name: input.name, createdAt: now, members: [] });
    });
    if (outcome.ok) logGroupChange(deps, auth, "group created", id);
    return outcome;
  } catch (error) {
    if (isGroupNameConflict(error)) return err({ code: "group_name_taken" });
    throw error;
  }
}

/** An Owner renames a group; the name stays unique among the workspace's active groups. */
export async function renameGroup(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { groupId: string; name: string },
): Promise<Result<{ renamed: boolean }, Forbidden | NameTaken | GroupNotFound>> {
  try {
    const outcome = await deps.db.transaction(async (tx) => {
      const role = await holdActiveRole(tx, auth, auth.userId);
      const group = await lockGroup(tx, auth, input.groupId);
      if (!group) return err({ code: "group_not_found" as const });
      if (!canManageGroups({ role })) return err({ code: "forbidden" as const });
      if (group.name === input.name) return ok({ renamed: false });
      await setGroupName(tx, auth, group.id, input.name);
      return ok({ renamed: true });
    });
    if (outcome.ok && outcome.value.renamed) logGroupChange(deps, auth, "group renamed", input.groupId);
    return outcome;
  } catch (error) {
    if (isGroupNameConflict(error)) return err({ code: "group_name_taken" });
    throw error;
  }
}

/**
 * An Owner puts a person of the workspace in the group (ADR-0105): they receive a grant derived from each of the
 * group's grants, with an audit entry each, and come back to the Rooms they were suspended in and now read whole, in
 * the same transaction (ADR-0054). Adding someone already in the group changes nothing.
 */
export async function addGroupMember(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { groupId: string; userId: string },
): Promise<Result<{ added: boolean; reinstated: number }, Forbidden | GroupNotFound | PersonNotFound>> {
  const now = deps.clock.now();
  const outcome = await changeGroupAccess<boolean, Forbidden | PersonNotFound>(
    deps,
    auth,
    input.groupId,
    async (tx, { role, group }) => {
      if (!canManageGroups({ role })) return err({ code: "forbidden" });
      if (!(await findActiveRole(tx, auth, input.userId))) return err({ code: "person_not_found" });
      if ((await listGroupMemberIds(tx, auth, group.id)).includes(input.userId))
        return ok({ userIds: [], collectionIds: [], gives: true, write: async () => false });
      const grants = await listGrantsOfGroup(tx, auth, group.id);
      return ok({
        userIds: [input.userId],
        collectionIds: grants.map((grant) => grant.collectionId),
        gives: true,
        write: async () => {
          await insertGroupMember(tx, auth, { id: uuidv7(now), groupId: group.id, userId: input.userId, now });
          await insertGroupGrants(tx, auth, {
            groupId: group.id,
            grants: grants.map(({ collectionId, role }) => ({
              id: uuidv7(now),
              collectionId,
              role,
              userId: input.userId,
            })),
            now,
          });
          for (const { collectionId } of grants) {
            await insertAccessEntry(tx, auth, {
              id: uuidv7(now),
              type: "access.granted",
              collectionId,
              subjectId: input.userId,
              createdAt: now,
            });
          }
          return true;
        },
      });
    },
  );
  if (!outcome.ok) return outcome;
  if (outcome.value.value) logGroupChange(deps, auth, "group member added", input.groupId, input.userId);
  return ok({ added: outcome.value.value, reinstated: outcome.value.reinstated });
}

/**
 * An Owner takes a person out of the group (ADR-0105): the grants derived from it are revoked, with an audit entry
 * each, and the person is suspended in every Room they no longer read whole, in the same transaction (ADR-0054). A
 * grant of their own, or another group's, keeps its access. A person who already left the workspace can be taken out.
 */
export async function removeGroupMember(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { groupId: string; userId: string },
): Promise<Result<{ removed: boolean; suspended: number }, Forbidden | GroupNotFound>> {
  const now = deps.clock.now();
  const outcome = await changeGroupAccess<boolean, Forbidden>(
    deps,
    auth,
    input.groupId,
    async (tx, { role, group }) => {
      if (!canManageGroups({ role })) return err({ code: "forbidden" });
      if (!(await listGroupMemberIds(tx, auth, group.id)).includes(input.userId))
        return ok({ userIds: [], collectionIds: [], gives: false, write: async () => false });
      const grants = await listGrantsOfGroup(tx, auth, group.id);
      return ok({
        userIds: [input.userId],
        collectionIds: grants.map((grant) => grant.collectionId),
        gives: false,
        write: async () => {
          await markGroupMembersRemoved(tx, auth, { groupId: group.id, userIds: [input.userId], now });
          await revokeGroupDerivedGrants(tx, auth, { groupId: group.id, userIds: [input.userId], now });
          return true;
        },
      });
    },
  );
  if (!outcome.ok) return outcome;
  if (outcome.value.value) logGroupChange(deps, auth, "group member removed", input.groupId, input.userId);
  return ok({ removed: outcome.value.value, suspended: outcome.value.suspended });
}

/**
 * An Owner removes the group (ADR-0105): its grants, the grants derived from them and its people are marked, and
 * whoever loses access is suspended where they no longer read whole, in the same transaction. The name is given back.
 */
export async function removeGroup(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  groupId: string,
): Promise<Result<{ suspended: number }, Forbidden | GroupNotFound>> {
  const now = deps.clock.now();
  const outcome = await changeGroupAccess<void, Forbidden>(deps, auth, groupId, async (tx, { role, group }) => {
    if (!canManageGroups({ role })) return err({ code: "forbidden" });
    return ok({
      userIds: await listGroupMemberIds(tx, auth, group.id),
      collectionIds: (await listGrantsOfGroup(tx, auth, group.id)).map((grant) => grant.collectionId),
      gives: false,
      write: async () => {
        await revokeGroupDerivedGrants(tx, auth, { groupId: group.id, now });
        await markGroupGrantsRevoked(tx, auth, { groupId: group.id, now });
        await markGroupMembersRemoved(tx, auth, { groupId: group.id, now });
        await markGroupRemoved(tx, auth, group.id, now);
      },
    });
  });
  if (!outcome.ok) return outcome;
  logGroupChange(deps, auth, "group removed", groupId);
  return ok({ suspended: outcome.value.suspended });
}

/**
 * What removing the group would take away, read without locks (the removal decides again under them): each person of
 * the workspace who would no longer read a Collection, because no grant of their own, no other group's, the open
 * audience nor the Owner's role gives it, and in how many Rooms they would be suspended.
 */
export async function previewGroupRemoval(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  groupId: string,
): Promise<Result<GroupRemovalImpact, Forbidden | GroupNotFound>> {
  return deps.db.transaction(async (tx) => {
    const role = await findActiveRole(tx, auth, auth.userId);
    const group = await findGroup(tx, auth, groupId);
    if (!group) return err({ code: "group_not_found" as const });
    if (!canManageGroups({ role })) return err({ code: "forbidden" as const });
    const collectionIds = (await listGrantsOfGroup(tx, auth, group.id)).map((grant) => grant.collectionId);
    const roles = await findActiveRoles(tx, auth, await listGroupMemberIds(tx, auth, group.id));
    const members = [...roles].flatMap(([userId, memberRole]) => (memberRole === "owner" ? [] : [userId]));
    const besides = await findGrantedCollectionIdsBesidesGroup(tx, auth, members, group.id);
    const open = new Set(await findOpenCollectionIds(tx, auth));
    const names = await findCollectionNames(tx, auth, collectionIds);
    const people = await findPeopleNames(tx, auth, members);
    const impact: GroupRemovalImpact = { people: [], roomCount: 0 };
    const rooms = new Set<string>();
    for (const userId of members) {
      const lost = collectionIds.filter((id) => !open.has(id) && !besides.get(userId)?.has(id));
      if (lost.length === 0) continue;
      let roomCount = 0;
      for (const roomId of await listRoomIdsOfPerson(tx, auth, userId, "active")) {
        const required = await findRequiredCollectionIds(tx, auth, roomId);
        if (!lost.some((id) => required.includes(id))) continue;
        roomCount += 1;
        rooms.add(roomId);
      }
      impact.people.push({
        userId,
        name: people.get(userId) ?? "",
        collections: lost.map((id) => ({ id, name: names.get(id) ?? "" })),
        roomCount,
      });
    }
    impact.people.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
    return ok({ ...impact, roomCount: rooms.size });
  });
}
