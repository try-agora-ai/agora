import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listMemberRecords, lockWorkspaceAndReadCaller } from "../identity/index.ts";
import { canSeeCollection } from "../policy/index.ts";
import { type AgentReturn, insertAccessEntry, listRoomIdsOfWorkspace } from "../rooms/index.ts";
import { agentReturns, knowledgeOfWaitingAgents } from "./agent-return.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { countActiveGrants, holdGrantHolders, insertGrant } from "./grants.repo.ts";
import { setCollectionAudience } from "./library.repo.ts";
import { announceRoomAccess, applyRoomAccess, findRoomsRequiringCollection, lockRooms } from "./room-access.ts";

export type AudienceChange =
  | { collectionId: string; audience: "open" }
  | { collectionId: string; audience: "restricted"; keepUserIds: readonly string[]; removeUserIds: readonly string[] };

export type AudienceChangeError =
  | ChangeRefusal
  | { code: "audience_impact_changed" }
  | { code: "company_collection_fixed" };

type Applied = Awaited<ReturnType<typeof applyRoomAccess>>;
type Changed = { kept: string[]; applied: Applied; returns: AgentReturn[]; activeGrants: number };

/**
 * ADR-0104: the active people of the workspace who read the Collection only while it is open, in the order they
 * joined: what restricting it takes from them unless they are kept. Owners read every Collection, and whoever holds a
 * grant, a maintainer among them, keeps reading it.
 */
export function readersByAudience<P extends { userId: string; role: WorkspaceRole }>(
  people: readonly P[],
  granted: ReadonlySet<string>,
): P[] {
  return people.filter(
    (person) => !canSeeCollection({ role: person.role }, { hasActiveGrant: granted.has(person.userId) }),
  );
}

/**
 * ADR-0104: the Owner or a maintainer of the Collection changes who reads it. Opening it gives nobody a grant: every
 * active person reads it, people who join later included, and whoever was suspended for lacking it, member or agent,
 * comes back where nothing else is missing. Restricting it names everyone who would lose it, each kept, with a grant
 * of `reader`, or removed, with `access.revoked` and a suspension in every Room that requires it; anyone in neither
 * list refuses the change whole (`audience_impact_changed`). One transaction, in the order of ADR-0026: the workspace
 * row for update, as a change of role, so no entry, grant, link or agent edit reads the audience meanwhile; every Room
 * of the workspace, by id; the Collection, with what the agents that may come back know; then grants.
 */
export async function changeCollectionAudience(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: AudienceChange,
): Promise<Result<{ changed: boolean; kept: number; suspended: number; reinstated: number }, AudienceChangeError>> {
  const { collectionId } = input;
  const outcome = await deps.db.transaction(async (tx): Promise<Result<Changed | null, AudienceChangeError>> => {
    await lockWorkspaceAndReadCaller(tx, auth);
    // Every Room, by id, before the Collection: an unlink takes its Room and then the Collection without the
    // workspace row, and the suspensions and returns below write in the Rooms after the Collection is held.
    const rooms = await listRoomIdsOfWorkspace(tx, auth);
    const held = await holdCollectionForChange(tx, auth, collectionId, async () => {
      await lockRooms(tx, auth, rooms);
      return knowledgeOfWaitingAgents(tx, auth, rooms);
    });
    if (!held.ok) return held;
    // #946: like Dust's Company Data, the Company stays open to everyone in the workspace.
    if (held.value.isCompany && input.audience === "restricted") return err({ code: "company_collection_fixed" });
    if (held.value.audience === input.audience) return ok(null);
    const requiring = await findRoomsRequiringCollection(tx, auth, collectionId);
    const members = await listMemberRecords(tx, auth);
    const granted = await holdGrantHolders(
      tx,
      auth,
      collectionId,
      members.map((person) => person.userId),
    );
    const people = readersByAudience(members, granted);
    const author = { type: "user" as const, id: auth.userId };
    if (input.audience === "open") {
      await setCollectionAudience(tx, auth, collectionId, "open");
      const applied: Applied = [];
      for (const { userId } of people) {
        const change = { userId, roomIds: requiring, author, grantedCollectionId: collectionId };
        applied.push(...(await applyRoomAccess(tx, deps, auth, change)));
      }
      // #757: last, with the people back in the Rooms they returned to.
      const returns = await agentReturns.bringBack(tx, deps, auth, { roomIds: rooms, author });
      return ok({ kept: [], applied, returns, activeGrants: await countActiveGrants(tx, auth) });
    }
    const keep = new Set(input.keepUserIds);
    const remove = new Set(input.removeUserIds);
    // Nobody loses access without having been shown: someone who joined since, or lost a grant since, was not.
    if (people.some(({ userId }) => !keep.has(userId) && !remove.has(userId)))
      return err({ code: "audience_impact_changed" });
    await setCollectionAudience(tx, auth, collectionId, "restricted");
    const now = deps.clock.now();
    const entry = (type: "access.granted" | "access.revoked", subjectId: string) =>
      insertAccessEntry(tx, auth, { id: uuidv7(now), type, collectionId, subjectId, createdAt: now });
    const kept = people.filter(({ userId }) => keep.has(userId)).map(({ userId }) => userId);
    for (const userId of kept) {
      await insertGrant(tx, auth, { id: uuidv7(now), collectionId, userId, now });
      await entry("access.granted", userId);
    }
    const applied: Applied = [];
    for (const { userId } of people.filter((person) => !kept.includes(person.userId))) {
      await entry("access.revoked", userId);
      applied.push(...(await applyRoomAccess(tx, deps, auth, { userId, roomIds: requiring, author })));
    }
    return ok({ kept, applied, returns: [], activeGrants: await countActiveGrants(tx, auth) });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value === null) return ok({ changed: false, kept: 0, suspended: 0, reinstated: 0 });
  const { kept, applied, returns, activeGrants } = outcome.value;
  for (const userId of kept) logGrantChange(deps, auth, "grant", { collectionId, userId, activeGrants });
  // Ids and counts only: never a name (ADR-0014).
  deps.logger.info("collection audience changed", {
    collectionId: toPublicId("collection", collectionId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    audience: input.audience,
    kept: kept.length,
  });
  const { suspended, reinstated } = await announceRoomAccess(deps, auth, applied);
  await agentReturns.announce(deps, auth, returns);
  return ok({ changed: true, kept: kept.length, suspended, reinstated });
}
