import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listMemberRecords, lockWorkspaceAndReadCaller } from "../identity/index.ts";
import { canSeeCollection } from "../policy/index.ts";
import { type AgentReturn, insertAccessEntry } from "../rooms/index.ts";
import { agentReturns, findRoomsWaitingForCollection, knowledgeOfWaitingAgents } from "./agent-return.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { countActiveGrants, holdGrantHolders, insertGrant } from "./grants.repo.ts";
import { setCollectionAudience } from "./library.repo.ts";
import { announceRoomAccess, applyRoomAccess, findRoomsRequiringCollection, lockRooms } from "./room-access.ts";

export type AudienceChange =
  | { collectionId: string; audience: "open" }
  | { collectionId: string; audience: "restricted"; keepUserIds: readonly string[]; removeUserIds: readonly string[] };

export type AudienceChangeError = ChangeRefusal | { code: "audience_impact_changed" };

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
    (person) =>
      !canSeeCollection({ role: person.role }, { hasActiveGrant: granted.has(person.userId), audience: "restricted" }),
  );
}

/**
 * ADR-0104: the Owner or a maintainer of the Collection changes who reads it. Opening it gives nobody a grant: every
 * active person reads it, people who join later included, and whoever was suspended for lacking it, member or agent,
 * comes back where nothing else is missing. Restricting it names everyone who would lose it, each kept, with a grant
 * of `reader`, or removed, with `access.revoked` and a suspension in every Room that requires it; anyone in neither
 * list refuses the change whole (`audience_impact_changed`). One transaction, in the order of ADR-0026: the workspace
 * row for update, as a change of role, so no entry, grant, link or agent edit reads the audience meanwhile; the Rooms
 * the change touches, by id; the Collection, with what the agents that may come back know; then grants.
 */
export async function changeCollectionAudience(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: AudienceChange,
): Promise<Result<{ changed: boolean; kept: number; suspended: number; reinstated: number }, AudienceChangeError>> {
  const { collectionId } = input;
  const outcome = await deps.db.transaction(async (tx): Promise<Result<Changed | null, AudienceChangeError>> => {
    await lockWorkspaceAndReadCaller(tx, auth);
    // Assigned by the callback before holdCollectionForChange can return successfully.
    let requiring!: string[];
    let returning!: string[];
    const held = await holdCollectionForChange(tx, auth, collectionId, async () => {
      requiring = await findRoomsRequiringCollection(tx, auth, collectionId);
      returning = input.audience === "open" ? await findRoomsWaitingForCollection(tx, auth, collectionId) : [];
      await lockRooms(tx, auth, [...new Set([...requiring, ...returning])].sort());
      return knowledgeOfWaitingAgents(tx, auth, returning);
    });
    if (!held.ok) return held;
    if (held.value.audience === input.audience) return ok(null);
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
        const roomIds = requiring;
        applied.push(
          ...(await applyRoomAccess(tx, deps, auth, { userId, roomIds, author, grantedCollectionId: collectionId })),
        );
      }
      // #757: last, with the people back in the Rooms they returned to.
      const returns = await agentReturns.bringBack(tx, deps, auth, { roomIds: returning, author });
      return ok({ kept: [], applied, returns, activeGrants: await countActiveGrants(tx, auth) });
    }
    const keep = new Set(input.keepUserIds);
    const remove = new Set(input.removeUserIds);
    // Nobody loses access without having been shown: someone who joined since, or lost a grant since, was not.
    if (people.some(({ userId }) => !keep.has(userId) && !remove.has(userId)))
      return err({ code: "audience_impact_changed" });
    await setCollectionAudience(tx, auth, collectionId, "restricted");
    const now = deps.clock.now();
    const kept: string[] = [];
    const applied: Applied = [];
    for (const { userId } of people) {
      const keeps = keep.has(userId);
      if (keeps) {
        await insertGrant(tx, auth, { id: uuidv7(now), collectionId, userId, now });
        kept.push(userId);
      }
      const type = keeps ? "access.granted" : "access.revoked";
      await insertAccessEntry(tx, auth, { id: uuidv7(now), type, collectionId, subjectId: userId, createdAt: now });
      if (!keeps) applied.push(...(await applyRoomAccess(tx, deps, auth, { userId, roomIds: requiring, author })));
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
