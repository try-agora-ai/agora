import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

// #15: presence and "typing" are ephemeral. They live only in Redis, with an expiry, and travel on the realtime
// channel; never in the Room's log nor in Postgres. If Redis restarts, the next heartbeat and typing signal rebuild
// them. Starting values, to be calibrated: the client beats every 20 s.
const PRESENCE_TTL_MS = 45_000;
const TYPING_TTL_MS = 5_000;
/** At most one accepted typing signal per person and Room in this window. */
const TYPING_WINDOW_SECONDS = 2;

/** Who is typing. Only people for now; an agent writing comes from its run, in the agent's reply issue. */
type TypingAuthor = { type: "user"; id: string };

/** What a follower of the Room sees live, besides the log. */
export type RoomLiveState = { present: string[]; typing: TypingAuthor[] };

/** The channel that tells every instance that the live state of a Room changed. Nothing else travels on it. */
export const roomLiveChannel = (roomId: string): string => `room-live:${roomId}`;

// One entry per (Room, person, stream): a person is present while one of their streams is alive.
const presenceKey = (roomId: string) => `presence:${roomId}`;
const typingKey = (roomId: string) => `typing:${roomId}`;
const presenceMember = (userId: string, streamId: string) => `${userId}:${streamId}`;

type LiveDeps = Pick<Deps, "redis" | "clock" | "logger">;

async function announceLiveChange(deps: LiveDeps, roomId: string): Promise<void> {
  await deps.redis.publish(roomLiveChannel(roomId), "changed");
}

/**
 * Marks a stream of the person as alive in the Room until the presence expires. Called when the stream opens and at
 * every heartbeat; the change is announced only when the entry was not there (a new stream, or Redis lost it).
 * The caller has already checked that the person is an active member.
 */
export async function keepPresent(
  deps: LiveDeps,
  auth: AuthContext,
  input: { roomId: string; streamId: string },
): Promise<void> {
  const now = deps.clock.now().getTime();
  const added = await deps.redis.addToExpiringSet(
    presenceKey(input.roomId),
    presenceMember(auth.userId, input.streamId),
    now + PRESENCE_TTL_MS,
    PRESENCE_TTL_MS,
  );
  if (added) await announceLiveChange(deps, input.roomId);
}

/**
 * The stream closed cleanly: its entry goes at once. A failure is logged, not raised: the entry expires by itself.
 * The entry is sealed for as long as a presence lasts, so a heartbeat of this stream still on its way when it closed
 * does not bring the person back with no stream open. The client never reuses the id of a closed stream.
 */
export async function leavePresence(
  deps: LiveDeps,
  auth: AuthContext,
  input: { roomId: string; streamId: string },
): Promise<void> {
  try {
    await deps.redis.removeFromExpiringSet(
      presenceKey(input.roomId),
      presenceMember(auth.userId, input.streamId),
      PRESENCE_TTL_MS,
    );
    await announceLiveChange(deps, input.roomId);
  } catch (error) {
    deps.logger.warn("room presence leave failed", {
      roomId: toPublicId("room", input.roomId),
      ...errorFields(error),
    });
  }
}

/**
 * Who is present and who is typing in the Room now, by `deps.clock`. People only, each once however many streams
 * they have, in a stable order.
 */
export async function readRoomLiveState(deps: LiveDeps, roomId: string): Promise<RoomLiveState> {
  const now = deps.clock.now().getTime();
  const [entries, typing] = await Promise.all([
    deps.redis.readExpiringSet(presenceKey(roomId), now),
    deps.redis.readExpiringSet(typingKey(roomId), now),
  ]);
  const present = [...new Set(entries.map((entry) => entry.slice(0, entry.indexOf(":"))))].sort();
  return { present, typing: typing.sort().map((id) => ({ type: "user", id })) };
}

/**
 * The heartbeat of a stream: keeps the person present in each of its Rooms for another `PRESENCE_TTL_MS`. The
 * person must be an active member of every Room, or nothing is renewed, as when the stream opened. A Room whose
 * presence Redis lost (a restart) gets it back, and the others see it at once.
 */
export async function renewPresence(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { streamId: string; roomIds: string[] },
): Promise<Result<void, RoomNotFound>> {
  for (const roomId of input.roomIds) {
    const access = await requireRoomAccess(deps, auth, roomId);
    if (!access.ok) return err(access.error);
  }
  await Promise.all(input.roomIds.map((roomId) => keepPresent(deps, auth, { roomId, streamId: input.streamId })));
  return ok(undefined);
}

/**
 * `typing(room_id)`: the person started or goes on writing (`typing: true`), or emptied the composer or sent the
 * message (`false`). What they write never leaves the browser; only that they are writing. An active member only.
 * Starts are limited to one per person and Room in each window of `TYPING_WINDOW_SECONDS`, by `deps.clock`; one over
 * it is dropped (`accepted: false`), and the client's next signal renews the state anyway.
 */
export async function signalTyping(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; typing: boolean },
): Promise<Result<{ accepted: boolean }, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return err(access.error);
  const ids = { roomId: toPublicId("room", input.roomId), userId: toPublicId("user", auth.userId) };
  if (!input.typing) {
    await deps.redis.removeFromExpiringSet(typingKey(input.roomId), auth.userId);
    await announceLiveChange(deps, input.roomId);
    return ok({ accepted: true });
  }
  const now = deps.clock.now().getTime();
  // The window is a bucket of the clock in the key, so a counter of Redis limits it without reading Redis's time.
  const window = Math.floor(now / (TYPING_WINDOW_SECONDS * 1_000));
  const hits = await deps.redis.countInWindow(
    `typing-rate:${input.roomId}:${auth.userId}:${window}`,
    TYPING_WINDOW_SECONDS * 2,
  );
  if (hits.count > 1) {
    // The source of the "signals dropped by the limit" metric.
    deps.logger.info("typing signal dropped", { ...ids, reason: "rate_limit" });
    return ok({ accepted: false });
  }
  // The source of the typing signal rate metric.
  deps.logger.info("typing signal accepted", ids);
  await deps.redis.addToExpiringSet(typingKey(input.roomId), auth.userId, now + TYPING_TTL_MS, TYPING_TTL_MS);
  await announceLiveChange(deps, input.roomId);
  return ok({ accepted: true });
}
