import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { insertAccessEntry, listActiveMemberIds, listRoomIdsOfPerson } from "../rooms/index.ts";
import { agentReturns, findRoomsWaitingFor, knowledgeOfWaitingAgents } from "./agent-return.ts";
import { findRequiredCollectionIds } from "./entry-requirement.ts";
import { lockGrantsForGroupChange, revokeGroupGrants } from "./grants.repo.ts";
import { type GroupRecord, lockCollectionsForGroupChange, lockGroup } from "./groups.repo.ts";
import { announceRoomAccess, applyRoomAccess, lockRooms } from "./room-access.ts";

// As for a person's grant (ADR-0054): a change that keeps meeting a new Room at each try is a bug, not a race.
const MAX_TRIES = 5;

export type GroupNotFound = { code: "group_not_found" };

/**
 * What a change of a group does to access: the people whose derived grants change, the Collections they change on,
 * whether it gives access (people may come back) or not (they may be suspended), and the
 * writes themselves, which run once every lock is held and must not fail.
 */
export type GroupChange<T, E extends { code: string }> = {
  userIds: readonly string[];
  collectionIds: readonly string[];
  /** Set when the change gives access, so people may come back; absent for one that takes it or changes a role. */
  gives?: true;
  /** A refusal decided under the Collections' locks, before any write: a group's grant checks its maintainer there. */
  authorize?: (role: WorkspaceRole) => Promise<Result<unknown, E>>;
  write: (tx: Tx) => Promise<T>;
};

/**
 * ADR-0105: runs a change of a group in one transaction, in the order of ADR-0054 with the group's row after the
 * workspace's: the workspace `FOR SHARE`, the group `FOR UPDATE`, the Rooms where the people are active (a revoke) or
 * suspended (a grant) and whose entry requirement includes one of the Collections, by id, with those where a suspended
 * agent waits for one of them (ADR-0082), then the Collections by id (the changed ones for update, the ones the waiting
 * agents know for share), then the active grants of the people and of the Rooms' other members in one pass by id, only
 * the rows the change rewrites for update and every other for share (ADR-0091, ADR-0105: all of the people's for update
 * deadlocks with an edit by one of them). The Rooms are read again after the grants; a new one starts the transaction
 * again. Then `write`, and, in the same transaction, the suspensions and returns of `applyRoomAccess`.
 */
export async function changeGroupAccess<T, E extends { code: string }>(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  groupId: string,
  plan: (tx: Tx, held: { role: WorkspaceRole; group: GroupRecord }) => Promise<Result<GroupChange<T, E>, E>>,
): Promise<Result<{ value: T; suspended: number; reinstated: number }, E | GroupNotFound>> {
  // Stryker disable next-line AssignmentOperator: `-=` differs only from the sixth try on, which needs a new Room committed between the reads of each of five tries
  // Stryker disable next-line ConditionalExpression: `false` fails every test before the first try (killed); `true` differs only from the sixth try on, unreachable without a bug
  // Stryker disable next-line EqualityOperator: `>` fails every test before the first try (killed); `<` differs only at the fifth try, unreachable without a bug
  for (let tries = 1; tries <= MAX_TRIES; tries += 1) {
    const outcome = await deps.db.transaction(async (tx) => {
      const role = await holdActiveRole(tx, auth, auth.userId);
      const group = await lockGroup(tx, auth, groupId);
      // A person who left the workspace sees none of its groups.
      if (!role || !group) return err<GroupNotFound>({ code: "group_not_found" });
      const planned = await plan(tx, { role, group });
      if (!planned.ok) return planned;
      const change = planned.value;
      // A change that gives access looks where the people are suspended; one that takes it or changes a role, where they
      // are active. The Rooms where an agent waits are held either way, which costs a lock and keeps one order.
      const affected = async () => {
        const rooms = await roomsRequiring(tx, auth, change, change.gives ? "suspended" : "active");
        const waiting = await roomsWaiting(tx, auth, change);
        return { rooms, all: [...new Set([...rooms.map((one) => one.roomId), ...waiting])].sort() };
      };

      const { rooms, all: locked } = await affected();
      await lockRooms(tx, auth, locked);
      const known = await knowledgeOfWaitingAgents(tx, auth, locked);
      await lockCollectionsForGroupChange(tx, auth, { changed: change.collectionIds, read: known });
      const allowed = (await change.authorize?.(role)) ?? ok(undefined);
      if (!allowed.ok) return allowed;
      const others = [];
      for (const roomId of locked) others.push(...(await listActiveMemberIds(tx, auth, roomId)));
      await lockGrantsForGroupChange(tx, auth, {
        groupId: group.id,
        collectionIds: change.collectionIds,
        userIds: [...change.userIds, ...others],
      });
      // Read again only now (ADR-0054): an entry or a link that held the grants may have committed in between.
      const lockedSet = new Set(locked);
      if ((await affected()).all.some((roomId) => !lockedSet.has(roomId))) return ok(null);

      const value = await change.write(tx);
      const author = { type: "user" as const, id: auth.userId };
      const applied = [];
      // One Room at a time, with the group's Collection it requires: a return names it, as a person's grant names its
      // own; a suspension names all the person lacks, whatever is passed.
      for (const { userId, roomId, collectionId } of rooms) {
        const one = { userId, roomIds: [roomId], author, grantedCollectionId: collectionId };
        applied.push(...(await applyRoomAccess(tx, deps, auth, one)));
      }
      // As a person's revoke (ADR-0054): only a change that gives access brings agents back. One that takes it away
      // suspends people first, and an agent that waited only for them would come back on a revoke.
      const returns = change.gives ? await agentReturns.bringBack(tx, deps, auth, { roomIds: locked, author }) : [];
      return ok({ value, applied, returns });
    });
    if (!outcome.ok) return outcome;
    if (outcome.value !== null) {
      const { suspended, reinstated } = await announceRoomAccess(deps, auth, outcome.value.applied);
      await agentReturns.announce(deps, auth, outcome.value.returns);
      return ok({ value: outcome.value.value, suspended, reinstated });
    }
  }
  // Stryker disable next-line StringLiteral: reached only after five tries that each met a new Room, never without a bug
  // Stryker disable next-line CallExpression: reached only after five tries that each met a new Room, never without a bug
  throw new Error("the Rooms requiring the group's Collections kept changing");
}

/**
 * Each Room where a person is `status` and whose entry requirement includes one of the Collections, with the first of
 * them it requires; by person, then by Room id.
 */
async function roomsRequiring(
  tx: Tx,
  auth: AuthContext,
  change: { userIds: readonly string[]; collectionIds: readonly string[] },
  status: "active" | "suspended",
): Promise<Array<{ userId: string; roomId: string; collectionId: string }>> {
  // Stryker disable next-line ArrayDeclaration: an element without fields changes nothing: lockRoom by an undefined id matches no row and applyRoomAccess finds no membership for an undefined person; the run let it survive
  const rooms = [];
  for (const userId of change.userIds) {
    for (const roomId of await listRoomIdsOfPerson(tx, auth, userId, status)) {
      const required = await findRequiredCollectionIds(tx, auth, roomId);
      const collectionId = change.collectionIds.find((one) => required.includes(one));
      if (collectionId !== undefined) rooms.push({ userId, roomId, collectionId });
    }
  }
  return rooms;
}

/** ADR-0082: the Rooms where a suspended agent waits for one of the Collections the people receive. */
async function roomsWaiting(
  tx: Tx,
  auth: AuthContext,
  change: { userIds: readonly string[]; collectionIds: readonly string[] },
): Promise<string[]> {
  const rooms = [];
  for (const userId of change.userIds) {
    for (const collectionId of change.collectionIds) {
      rooms.push(...(await findRoomsWaitingFor(tx, auth, { collectionId, userId })));
    }
  }
  return rooms;
}

/** Revokes the grants derived from the group, with an audit entry for each one revoked, as a person's revoke writes. */
export async function revokeGroupDerivedGrants(
  tx: Tx,
  auth: AuthContext,
  input: { groupId: string; userIds?: readonly string[]; collectionIds?: readonly string[]; now: Date },
): Promise<void> {
  for (const { collectionId, userId } of await revokeGroupGrants(tx, auth, input)) {
    await insertAccessEntry(tx, auth, {
      id: uuidv7(input.now),
      type: "access.revoked",
      collectionId,
      subjectId: userId,
      createdAt: input.now,
    });
  }
}
