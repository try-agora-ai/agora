import { toPublicId } from "@agora/contracts";
import { sql } from "drizzle-orm";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findLastOwnerOpening, insertOwnerOpening } from "./audit.repo.ts";
import { type RoomAccess, type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

/**
 * Whether an opening repeats the last one recorded: it came less than `windowMs` after it. Reconnecting, reloading the
 * page and scrolling the history all read the Room again; inside the window they are the same reading session (#21).
 * A last opening dated after `now`, by the clock of another instance, also repeats it.
 */
export function isRepeatOpening(last: Date | null, now: Date, windowMs: number): boolean {
  return last !== null && now.getTime() - last.getTime() < windowMs;
}

/**
 * Records in the log of audit that an Owner opened a Room they are not a member of, unless they opened it inside the
 * window (`deps.ownerOpeningWindowMs`). Two readings at once record one entry: the transaction takes a lock of the
 * (Owner, Room) pair before reading the last entry. It is an advisory lock, not a row lock, so it stays out of the
 * order of locks of ADR-0026: nothing else is locked in this transaction.
 */
async function recordOwnerOpening(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs">,
  auth: AuthContext,
  roomId: string,
): Promise<void> {
  const now = deps.clock.now();
  const recorded = await deps.db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`owner-opening:${auth.userId}:${roomId}`}, 0))`,
    );
    if (isRepeatOpening(await findLastOwnerOpening(tx, auth, roomId), now, deps.ownerOpeningWindowMs)) return false;
    await insertOwnerOpening(tx, auth, { id: uuidv7(now), roomId, createdAt: now });
    return true;
  });
  // The source of the counter of openings by Owner (#21): ids only, nothing of the Room's content (ADR-0014).
  if (recorded) {
    deps.logger.info("owner room opened", {
      roomId: toPublicId("room", roomId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
    });
  }
}

/**
 * ADR-0169: whether the person talks to the agent now, decided by the Library, which keeps the agents' audiences and
 * sits above this module; handed in as `ReadableCollections` is.
 */
type ConversationTalk = (db: Db | Tx, auth: AuthContext, agentId: string) => Promise<boolean>;

/** What a reading of a Room takes besides `Deps`: ADR-0169, the check of a conversation with an agent. */
export type WithConversationTalk = { conversationTalk?: ConversationTalk | undefined };

/**
 * ADR-0169: whether a conversation opened with an agent is closed to the person now, out of the agent's audience.
 * Without `conversationTalk` to say otherwise it is, so an operation that forgot the check closes rather than opens.
 */
export async function conversationTalkRefused(
  deps: { db: Db | Tx } & WithConversationTalk,
  auth: AuthContext,
  access: Pick<RoomAccess, "conversationAgentId">,
): Promise<boolean> {
  const { conversationAgentId } = access;
  return conversationAgentId !== undefined && !(await deps.conversationTalk?.(deps.db, auth, conversationAgentId));
}

/**
 * The check of every reading of a Room (opening it, a page of its log, following it): the same as `requireRoomAccess`,
 * and, when the person reads as an Owner without being a member, the opening is recorded (#21). ADR-0169: a
 * conversation opened with an agent reads only while its owner talks to the agent; without `conversationTalk` to say
 * so, it reads as one that does not exist, so a reading that forgot it closes rather than opens.
 */
export async function openRoomForReading(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs"> & WithConversationTalk,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomAccess, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (await conversationTalkRefused(deps, auth, access.value)) return err({ code: "room_not_found" });
  if (access.value.membership === null) await recordOwnerOpening(deps, auth, roomId);
  return ok(access.value);
}
