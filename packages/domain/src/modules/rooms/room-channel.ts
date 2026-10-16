import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";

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

/** The Pub/Sub channel of one person: what reaches them in any Room they are in, whichever they have open. */
export const personChannel = (userId: string): string => `person:${userId}`;

/**
 * Tells the person, on every instance, that a message mentions them. After the commit, like the Room's notice; a lost
 * one is recovered when their list of Rooms is read again, which computes the mark from Postgres.
 */
export async function announceMention(
  deps: Pick<Deps, "redis" | "logger">,
  notice: RoomNotice & { userId: string },
): Promise<void> {
  try {
    await deps.redis.publish(personChannel(notice.userId), JSON.stringify({ roomId: notice.roomId, seq: notice.seq }));
  } catch (error) {
    deps.logger.warn("room mention announcement failed", {
      roomId: toPublicId("room", notice.roomId),
      seq: notice.seq,
      ...errorFields(error),
    });
  }
}
