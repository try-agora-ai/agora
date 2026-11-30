import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRoles, findPeopleNames } from "../identity/index.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { insertAccessEntry } from "../rooms/index.ts";
import { type ChangeRefusal, checkCollectionMaintainer, findVisibleCollection } from "./collection-access.ts";
import { insertGroupGrants, setGroupGrantsRole } from "./grants.repo.ts";
import { changeGroupAccess, type GroupNotFound, revokeGroupDerivedGrants } from "./group-access.ts";
import {
  insertGroupGrant,
  listGrantsOfGroup,
  listGroupGrantsOfCollection,
  listGroupMemberIds,
  listGroupRecords,
  listMembersOfGroups,
  lockGroup,
  markGroupGrantRevoked,
  setGroupGrantRole,
} from "./groups.repo.ts";

type Role = "reader" | "maintainer";

/** A group's grant to the Collection, as its Access tab shows it. */
export type CollectionGroupGrantView = {
  groupId: string;
  name: string;
  role: Role;
  memberCount: number;
  grantedBy: { id: string; name: string | null };
  grantedAt: Date;
};

function logGroupGrant(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  msg: string,
  change: { collectionId: string; groupId: string },
) {
  deps.logger.info(msg, {
    collectionId: toPublicId("collection", change.collectionId),
    groupId: toPublicId("group", change.groupId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
  });
}

/**
 * #1409: the groups chosen for a Collection being created, locked in id order as every change of groups takes them;
 * one not found refuses the creation before anything is written.
 */
export async function holdGroupsForNewCollection(
  tx: Tx,
  auth: AuthContext,
  groupIds: readonly string[],
): Promise<Result<string[], GroupNotFound>> {
  const held = [...new Set(groupIds)].sort();
  for (const groupId of held) if (!(await lockGroup(tx, auth, groupId))) return err({ code: "group_not_found" });
  return ok(held);
}

/**
 * #1409: the groups held by `holdGroupsForNewCollection` read the new Collection, as `grantGroupAccess` writes it: each
 * group's grant, then a derived grant and an audit entry for each of its people still in the workspace. A Collection
 * created now is in no Room, so no Room has anyone to bring back.
 */
export async function grantNewCollectionToGroups(
  tx: Tx,
  auth: AuthContext,
  input: { collectionId: string; groupIds: readonly string[]; now: Date },
): Promise<void> {
  const { collectionId, now } = input;
  for (const groupId of input.groupIds) {
    const people = await listGroupMemberIds(tx, auth, groupId);
    const inWorkspace = await findActiveRoles(tx, auth, people);
    const userIds = people.filter((userId) => inWorkspace.has(userId));
    await insertGroupGrant(tx, auth, { id: uuidv7(now), groupId, collectionId, role: "reader", now });
    await insertGroupGrants(tx, auth, {
      groupId,
      grants: userIds.map((userId) => ({ id: uuidv7(now), collectionId, userId, role: "reader" as const })),
      now,
    });
    for (const userId of userIds) {
      await insertAccessEntry(tx, auth, {
        id: uuidv7(now),
        type: "access.granted",
        collectionId,
        subjectId: userId,
        createdAt: now,
      });
    }
  }
}

/**
 * An Owner or the Collection's maintainer grants a group access to it (ADR-0101, ADR-0105): every person of the group
 * receives a derived grant with the group's role and an audit entry, and comes back to the Rooms they now read whole,
 * in the same transaction (ADR-0054). Granting again with another role changes the role of the group's grant and of
 * every grant derived from it; an omitted or equal role changes nothing.
 */
export async function grantGroupAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; groupId: string; role?: Role },
): Promise<Result<{ granted: boolean; reinstated: number }, ChangeRefusal | GroupNotFound>> {
  const now = deps.clock.now();
  const outcome = await changeGroupAccess<boolean, ChangeRefusal>(deps, auth, input.groupId, async (tx, { group }) => {
    // ADR-0105: who left the workspace stays in the group without access; a grant given now does not reach them, as a
    // person's grant refuses them.
    const people = await listGroupMemberIds(tx, auth, group.id);
    const inWorkspace = await findActiveRoles(tx, auth, people);
    const userIds = people.filter((userId) => inWorkspace.has(userId));
    const current = (await listGrantsOfGroup(tx, auth, group.id)).find(
      (grant) => grant.collectionId === input.collectionId,
    );
    const entries = async () => {
      for (const userId of userIds) {
        await insertAccessEntry(tx, auth, {
          id: uuidv7(now),
          type: "access.granted",
          collectionId: input.collectionId,
          subjectId: userId,
          createdAt: now,
        });
      }
    };
    const base = {
      collectionIds: [input.collectionId],
      authorize: (role: WorkspaceRole) => checkCollectionMaintainer(tx, auth, role, input.collectionId),
    };
    if (current !== undefined) {
      // As a person's: an omitted role keeps a maintainer one, so granting again never demotes.
      const role = input.role;
      if (role === undefined || role === current.role) return ok({ ...base, userIds: [], write: async () => false });
      return ok({
        ...base,
        userIds,
        write: async () => {
          await setGroupGrantRole(tx, auth, { groupId: group.id, collectionId: input.collectionId, role });
          await setGroupGrantsRole(tx, auth, { groupId: group.id, collectionId: input.collectionId, role });
          await entries();
          return false;
        },
      });
    }
    const role = input.role ?? "reader";
    return ok({
      ...base,
      userIds,
      gives: true as const,
      write: async () => {
        await insertGroupGrant(tx, auth, {
          id: uuidv7(now),
          groupId: group.id,
          collectionId: input.collectionId,
          role,
          now,
        });
        await insertGroupGrants(tx, auth, {
          groupId: group.id,
          grants: userIds.map((userId) => ({ id: uuidv7(now), collectionId: input.collectionId, userId, role })),
          now,
        });
        await entries();
        return true;
      },
    });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value.value) logGroupGrant(deps, auth, "group access granted", input);
  return ok({ granted: outcome.value.value, reinstated: outcome.value.reinstated });
}

/**
 * An Owner or the Collection's maintainer revokes a group's access (ADR-0105): the group's grant and every grant
 * derived from it are marked, with an audit entry each, and whoever no longer reads a Room whole is suspended there in
 * the same transaction (ADR-0054). Revoking an access the group does not have changes nothing.
 */
export async function revokeGroupAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; groupId: string },
): Promise<Result<{ revoked: boolean; suspended: number }, ChangeRefusal | GroupNotFound>> {
  const now = deps.clock.now();
  const outcome = await changeGroupAccess<boolean, ChangeRefusal>(deps, auth, input.groupId, async (tx, { group }) => {
    const base = {
      collectionIds: [input.collectionId],
      authorize: (role: WorkspaceRole) => checkCollectionMaintainer(tx, auth, role, input.collectionId),
    };
    const granted = (await listGrantsOfGroup(tx, auth, group.id)).some(
      (grant) => grant.collectionId === input.collectionId,
    );
    if (!granted) return ok({ ...base, userIds: [], write: async () => false });
    return ok({
      ...base,
      userIds: await listGroupMemberIds(tx, auth, group.id),
      write: async () => {
        await markGroupGrantRevoked(tx, auth, { groupId: group.id, collectionId: input.collectionId, now });
        await revokeGroupDerivedGrants(tx, auth, { groupId: group.id, collectionIds: [input.collectionId], now });
        return true;
      },
    });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value.value) logGroupGrant(deps, auth, "group access revoked", input);
  return ok({ revoked: outcome.value.value, suspended: outcome.value.suspended });
}

/**
 * The groups with access to the Collection and the ones that could receive it, for whoever maintains it (ADR-0101):
 * not found for whoever does not see it, forbidden for a reader.
 */
export async function listCollectionGroups(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<
  Result<
    { grants: CollectionGroupGrantView[]; groups: Array<{ id: string; name: string; memberCount: number }> },
    ChangeRefusal
  >
> {
  const visible = await findVisibleCollection(deps.db, auth, collectionId);
  if (!visible) return err({ code: "collection_not_found" });
  if (!canMaintainCollection({ role: visible.role }, { isMaintainer: visible.isMaintainer }))
    return err({ code: "forbidden" });
  const groups = await listGroupRecords(deps.db, auth);
  const members = await listMembersOfGroups(deps.db, auth);
  const grants = await listGroupGrantsOfCollection(deps.db, auth, collectionId);
  const names = await findPeopleNames(deps.db, auth, [...new Set(grants.map((grant) => grant.grantedBy))]);
  const granted = new Set(grants.map((grant) => grant.groupId));
  const memberCount = (groupId: string) => members.get(groupId)?.length ?? 0;
  return ok({
    grants: grants.map((grant) => ({
      groupId: grant.groupId,
      name: grant.name,
      role: grant.role,
      memberCount: memberCount(grant.groupId),
      grantedBy: { id: grant.grantedBy, name: names.get(grant.grantedBy) ?? null },
      grantedAt: grant.grantedAt,
    })),
    groups: groups
      .filter((group) => !granted.has(group.id))
      .map((group) => ({ id: group.id, name: group.name, memberCount: memberCount(group.id) })),
  });
}
