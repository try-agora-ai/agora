import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { listMembers } from "./rooms.repo.ts";

/** The Pub/Sub channel of a Room; the Redis interface adds the environment's prefix. */
export const roomChannel = (roomId: string): string => `room:${roomId}`;

/** What travels on the channel. Only ids: whoever receives it reads the events from Postgres (ADR-0005). */
export type RoomNotice = { roomId: string; seq: number };

export function parseRoomNotice(message: string): RoomNotice | undefined {
  let notice: unknown;
  try {
    notice = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (typeof notice !== "object" || notice === null || !("roomId" in notice) || !("seq" in notice)) return undefined;
  const { roomId, seq } = notice;
  return typeof roomId === "string" && typeof seq === "number" ? { roomId, seq } : undefined;
}

/**
 * Tells every instance that the Room has a new event. Called only after the transaction committed (ADR-0005,
 * ADR-0010). A failure is logged and not raised: the event is already stored, and a lost notice is recovered by the
 * next one, because subscribers read from Postgres everything after the last seq they delivered.
 */
export async function announceRoomEvent(deps: Pick<Deps, "redis" | "logger">, notice: RoomNotice): Promise<void> {
  try {
    await deps.redis.publish(roomChannel(notice.roomId), JSON.stringify(notice));
  } catch (error) {
    deps.logger.warn("room event announcement failed", {
      roomId: toPublicId("room", notice.roomId),
      seq: notice.seq,
      ...errorFields(error),
    });
  }
}

/**
 * What changed in a Room on its members' channel: pending approvals (#388), working runs (#417), or a message of the
 * other person in a direct message (#1161). No `seq` and no content: whoever hears it reads the list again.
 */
export type AttentionKind = "approvals" | "working" | "direct_message";
type AttentionNotice = { roomId: string; attention: AttentionKind };
const isAttentionKind = (value: unknown): value is AttentionKind =>
  value === "approvals" || value === "working" || value === "direct_message";

export function parseAttentionNotice(message: string): AttentionNotice | undefined {
  let notice: unknown;
  try {
    notice = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (typeof notice !== "object" || notice === null || !("roomId" in notice) || !("attention" in notice)) {
    return undefined;
  }
  const { roomId, attention } = notice;
  return typeof roomId === "string" && isAttentionKind(attention) ? { roomId, attention } : undefined;
}

/**
 * #388 (P12 of epic #4): tells who asked for a run that its reply, or the line of its failure, is in the Room at `seq`,
 * as a mention of them is told. After the commit; only while they are an active member, as the "@" of their list is
 * (#304). Answers whether they were told.
 */
export async function announceRunEndTo(
  deps: Pick<Deps, "db" | "redis" | "logger">,
  auth: AuthContext,
  notice: RoomNotice & { userId: string },
): Promise<boolean> {
  const members = await listMembers(deps.db, auth, notice.roomId);
  if (!members.some((member) => member.userId === notice.userId)) return false;
  return announceMention(deps, notice);
}

/**
 * Tells every active member of the Room, on their channel, that its pending approvals or working runs changed. After the commit,
 * like the Room's notice; a lost one is recovered when their list of Rooms is read again, which counts them from
 * Postgres. A suspended member is not active, and hears nothing (#304). Answers how many people it told.
 */
export async function announceAttention(
  deps: Pick<Deps, "db" | "redis" | "logger">,
  auth: AuthContext,
  roomId: string,
  kind: Exclude<AttentionKind, "direct_message"> = "approvals",
): Promise<number> {
  const members = await listMembers(deps.db, auth, roomId);
  return tellAttention(
    deps,
    members.map(({ userId }) => userId),
    { roomId, attention: kind },
  );
}

/**
 * #1161: tells these people, on their channel, that a direct message of theirs has a new message from the other one.
 * After the commit; the delivery checks again that they still read it (`followAttention`).
 */
export async function announceDirectMessage(
  deps: Pick<Deps, "redis" | "logger">,
  roomId: string,
  userIds: string[],
): Promise<number> {
  return tellAttention(deps, userIds, { roomId, attention: "direct_message" });
}

async function tellAttention(
  deps: Pick<Deps, "redis" | "logger">,
  userIds: string[],
  notice: AttentionNotice,
): Promise<number> {
  const { roomId } = notice;
  const told = await Promise.all(
    userIds.map(async (userId) => {
      try {
        await deps.redis.publish(personChannel(userId), JSON.stringify(notice));
        return 1;
      } catch (error) {
        deps.logger.warn("room attention announcement failed", {
          roomId: toPublicId("room", roomId),
          ...errorFields(error),
        });
        return 0;
      }
    }),
  );
  return told.reduce<number>((sum, one) => sum + one, 0);
}

/** The Pub/Sub channel of one person: what reaches them in any Room they are in, whichever they have open. */
export const personChannel = (userId: string): string => `person:${userId}`;

/**
 * Tells the person, on every instance, that a message mentions them. After the commit, like the Room's notice; a lost
 * one is recovered when their list of Rooms is read again, which computes the mark from Postgres.
 */
export async function announceMention(
  deps: Pick<Deps, "redis" | "logger">,
  notice: RoomNotice & { userId: string },
): Promise<boolean> {
  try {
    await deps.redis.publish(personChannel(notice.userId), JSON.stringify({ roomId: notice.roomId, seq: notice.seq }));
    return true;
  } catch (error) {
    deps.logger.warn("room mention announcement failed", {
      roomId: toPublicId("room", notice.roomId),
      seq: notice.seq,
      ...errorFields(error),
    });
    return false;
  }
}
