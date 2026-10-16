import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { parseRoomNotice, roomChannel } from "./room-channel.ts";
import type { RoomEvent } from "./room-event.ts";
import { findLastSeq, listEvents } from "./rooms.repo.ts";

// How many events one read of the log brings; a longer replay takes several reads.
const PAGE = 200;

/** Where the events of a followed Room go: the connection of the person who follows it. */
type RoomFollowSink = {
  /** Events in ascending seq, each once and with no gap after the position the follow started from. */
  deliver(roomId: string, events: RoomEvent[]): Promise<void>;
  /** The person stopped being an active member: nothing more of this Room is delivered. */
  end(roomId: string, reason: "not_a_member"): Promise<void>;
  /** Reading the log failed (Postgres down): the connection should close, and the client reconnects from its seq. */
  fail(roomId: string, error: unknown): void;
};

export type RoomFollow = {
  roomId: string;
  /** The Room's last seq when the follow opened: where the client is, when it gave no position. */
  lastSeq: number;
  /** Starts delivering: first what is after the position, then each new event. Notices that came before wait. */
  start(sink: RoomFollowSink): void;
  /** Stops delivering and leaves the Room's channel. */
  stop(): Promise<void>;
};

/**
 * `subscribe(room_id, last_seen_seq?)`: follows the log of a Room for an active member. Without `lastSeenSeq`
 * nothing old is delivered, only what comes after the Room's current seq; with it, everything after it, then live
 * events. Events always come from Postgres; the Redis notice only says that there is something new (ADR-0005).
 * Membership is checked again before every page read, so a person who leaves the Room stops receiving at once.
 */
export async function followRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; lastSeenSeq?: number | undefined },
): Promise<Result<RoomFollow, RoomNotFound>> {
  const ids = { roomId: toPublicId("room", input.roomId), userId: toPublicId("user", auth.userId) };
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) {
    deps.logger.info("room subscription refused", { ...ids, reason: access.error.code });
    return access;
  }

  let sink: RoomFollowSink | undefined;
  let delivered = 0;
  let stopped = false;
  let running = false;
  let again = false;
  let replay = input.lastSeenSeq !== undefined;

  async function readUntilCurrent(target: RoomFollowSink): Promise<void> {
    do {
      again = false;
      let count = 0;
      for (;;) {
        // Before every page, not once per read: a replay spans several pages, and a person removed while it runs
        // must not receive what comes after the removal. The check and the page share one snapshot: a removal
        // commits together with its `member.removed`, so a page read while the person is still a member holds
        // nothing written after the removal. In two reads, a removal committed between them would leak.
        const page = await deps.db.transaction(
          async (tx) => {
            const allowed = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
            if (!allowed.ok) return null;
            return listEvents(tx, auth, { roomId: input.roomId, after: delivered, limit: PAGE });
          },
          { isolationLevel: "repeatable read", accessMode: "read only" },
        );
        if (stopped) return;
        if (page === null) {
          stopped = true;
          deps.logger.info("room subscription ended", { ...ids, reason: "not_a_member" });
          await target.end(input.roomId, "not_a_member");
          await leave();
          return;
        }
        const events = page;
        if (events.length === 0) break;
        await target.deliver(input.roomId, events);
        delivered = events.at(-1)?.seq ?? delivered;
        count += events.length;
        // The source of the commit-to-delivery latency and of the replay size metrics.
        const newest = events.at(-1)?.createdAt.getTime() ?? 0;
        deps.logger.info(replay ? "room replay delivered" : "room events delivered", {
          ...ids,
          events: count,
          seq: delivered,
          latencyMs: Math.max(deps.clock.now().getTime() - newest, 0),
        });
      }
      replay = false;
    } while (again && !stopped);
  }

  function catchUp(): void {
    if (!sink || stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    const target = sink;
    readUntilCurrent(target)
      .catch((error: unknown) => {
        stopped = true;
        target.fail(input.roomId, error);
        return leave();
      })
      .finally(() => {
        running = false;
      });
  }

  // ADR-0005: subscribe first, then read the position. In the other order, an event committed between the
  // read and the subscription would never be announced to this follow.
  const unsubscribe = await deps.redis.subscribe(roomChannel(input.roomId), (message) => {
    const notice = parseRoomNotice(message);
    if (notice && notice.seq > delivered) catchUp();
  });
  let left: Promise<void> | undefined;
  const leave = () => {
    left ??= unsubscribe();
    return left;
  };
  let lastSeq: number;
  try {
    lastSeq = await findLastSeq(deps.db, auth, input.roomId);
  } catch (error) {
    await leave();
    throw error;
  }
  delivered = input.lastSeenSeq ?? lastSeq;
  deps.logger.info("room subscription started", { ...ids, lastSeenSeq: input.lastSeenSeq ?? null, lastSeq });

  return ok({
    roomId: input.roomId,
    lastSeq,
    start(target) {
      sink = target;
      // Covers the replay and anything committed between reading `lastSeq` and now.
      catchUp();
    },
    async stop() {
      if (!stopped) deps.logger.info("room subscription ended", { ...ids, reason: "closed" });
      stopped = true;
      await leave();
    },
  });
}
