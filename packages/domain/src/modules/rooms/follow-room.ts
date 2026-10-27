import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { ok, type Result } from "../../platform/result.ts";
import { openRoomForReading } from "./owner-opening.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { parseRoomNotice, roomChannel } from "./room-channel.ts";
import type { RoomEvent } from "./room-event.ts";
import { roomEventViews, type ToolAccountLabels } from "./room-event-view.ts";
import { enterPresence, leavePresence, type RoomLiveState, readRoomLiveState, roomLiveChannel } from "./room-live.ts";
import { findLastSeq, findMembership, listEvents } from "./rooms.repo.ts";

// How many events one read of the log brings; a longer replay takes several reads.
const PAGE = 200;

type RoomFollowEnd = "not_a_member" | "suspended";

/** Where the events of a followed Room go: the connection of the person who follows it. */
type RoomFollowSink = {
  /** Events in ascending seq, each once and with no gap after the position the follow started from. */
  deliver(roomId: string, events: RoomEvent[]): Promise<void>;
  /**
   * The person stopped being an active member: nothing more of this Room is delivered. `suspended` when they lost
   * access to a Collection the Room requires (#304), `not_a_member` otherwise.
   */
  end(roomId: string, reason: RoomFollowEnd): Promise<void>;
  /** Reading the log failed (Postgres down): the connection should close, and the client reconnects from its seq. */
  fail(roomId: string, error: unknown): void;
  /**
   * The people present in the Room changed (#15): the whole list, the person included when their stream counts.
   * Ephemeral, without seq. A sink without it does not show presence.
   */
  presence?(roomId: string, people: string[]): Promise<void>;
  /** Who is typing changed: the whole list, never the person themself. A sink without it does not show it. */
  typing?(roomId: string, authors: RoomLiveState["typing"]): Promise<void>;
};

export type RoomFollow = {
  roomId: string;
  /** The Room's last seq when the follow opened: where the client is, when it gave no position. */
  lastSeq: number;
  /** Starts delivering: first what is after the position, then each new event. Notices that came before wait. */
  start(sink: RoomFollowSink): void;
  /**
   * Reads the live state again and sends what changed. The expiry of presence and typing announces nothing, so the
   * caller calls it on a timer.
   */
  checkLive(): void;
  /** Stops delivering, leaves the Room's channels and, when the stream counted as presence, the presence. */
  stop(): Promise<void>;
};

/**
 * `subscribe(room_id, last_seen_seq?)`: follows the log of a Room for an active member. Without `lastSeenSeq`
 * nothing old is delivered, only what comes after the Room's current seq; with it, everything after it, then live
 * events. Events always come from Postgres; the Redis notice only says that there is something new (ADR-0005).
 * Membership is checked again before every page read, so a person who leaves the Room stops receiving at once.
 * With `streamId`, the stream counts as the person's presence in the Room while it is open and its heartbeat goes on
 * (#15), but only while they are a member: an Owner who reads the Room without being one is not present in it, and
 * their opening is recorded (#21). Their reading is checked again on every live check too, so losing the role cuts
 * them off without waiting for a new event. Presence and typing are sent only when they differ from what this follow last sent, starting from nobody.
 */
export async function followRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "ownerOpeningWindowMs"> & {
    toolAccountLabels?: ToolAccountLabels;
  },
  auth: AuthContext,
  input: { roomId: string; lastSeenSeq?: number | undefined; streamId?: string | undefined },
): Promise<Result<RoomFollow, RoomNotFound>> {
  const ids = { roomId: toPublicId("room", input.roomId), userId: toPublicId("user", auth.userId) };
  const access = await openRoomForReading(deps, auth, input.roomId);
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
  // An Owner who reads without being a member (#21): not present in the Room, and checked on every live check.
  let reading = access.value.membership === null;
  let inPresence = false;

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
          async (tx): Promise<{ events: RoomEvent[]; ended?: RoomFollowEnd }> => {
            const allowed = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
            if (!allowed.ok) {
              // #304 (#3, E5): a suspension commits with its `member.suspended`, so this snapshot, which no longer
              // reads the Room, holds it, and the stream ends before it.
              const own = await findMembership(tx, auth, input.roomId, auth.userId);
              return { events: [], ended: own?.status === "suspended" ? "suspended" : "not_a_member" };
            }
            reading = allowed.value.membership === null;
            const events = await listEvents(tx, auth, { roomId: input.roomId, after: delivered, limit: PAGE });
            // #304 (#3, E5): the person's own `member.suspended` ends the stream where it is, whatever their status
            // now: a return committed before this page was read must not deliver what was written while suspended.
            const cut = events.findIndex(
              (event) => event.type === "member.suspended" && event.payload.userId === auth.userId,
            );
            const visible = await roomEventViews(
              tx,
              auth,
              input.roomId,
              cut === -1 ? events : events.slice(0, cut),
              deps.toolAccountLabels,
            );
            return cut === -1 ? { events: visible } : { events: visible, ended: "suspended" };
          },
          { isolationLevel: "repeatable read", accessMode: "read only" },
        );
        if (stopped) return;
        // An Owner who left the Room goes on reading it, but is no longer present in it (#21).
        if (reading && inPresence && input.streamId) {
          inPresence = false;
          await leavePresence(deps, auth, { roomId: input.roomId, streamId: input.streamId });
        }
        const { events, ended } = page;
        if (events.length > 0) {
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
        if (ended) {
          // Closed by the client while the events before the cut were delivered: nothing to end.
          if (stopped) return;
          stopped = true;
          deps.logger.info("room subscription ended", { ...ids, reason: ended });
          await target.end(input.roomId, ended);
          await leave();
          return;
        }
        if (events.length === 0) break;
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

  // What this follow last sent; the client starts from nobody present and nobody typing.
  let sentPresent: string[] = [];
  let sentTyping: RoomLiveState["typing"] = [];
  let checking = false;
  let checkAgain = false;

  async function sendLiveChanges(target: RoomFollowSink): Promise<void> {
    do {
      checkAgain = false;
      const state = await readRoomLiveState(deps, input.roomId);
      const typing = state.typing.filter((author) => author.id !== auth.userId);
      const presenceChanged = JSON.stringify(state.present) !== JSON.stringify(sentPresent);
      const typingChanged = JSON.stringify(typing) !== JSON.stringify(sentTyping);
      if (!presenceChanged && !typingChanged) continue;
      // Only an active member receives who is in the Room. One who left is ended by the read of the log.
      const allowed = await requireRoomAccess(deps, auth, input.roomId);
      if (stopped) return;
      if (!allowed.ok) {
        catchUp();
        return;
      }
      if (presenceChanged) {
        sentPresent = state.present;
        await target.presence?.(input.roomId, state.present);
      }
      if (typingChanged) {
        sentTyping = typing;
        await target.typing?.(input.roomId, typing);
      }
    } while (checkAgain && !stopped);
  }

  function checkLive(): void {
    if (!sink || stopped) return;
    // The reading of an Owner rests on their role, whose change announces nothing on the Room's channel.
    if (reading) catchUp();
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    const target = sink;
    sendLiveChanges(target)
      .catch((error: unknown) => {
        // Live state is a nicety: Redis being down must not close the stream, which still delivers the log.
        deps.logger.warn("room live state failed", { ...ids, ...errorFields(error) });
      })
      .finally(() => {
        checking = false;
      });
  }

  // ADR-0005: subscribe first, then read the position. In the other order, an event committed between the
  // read and the subscription would never be announced to this follow.
  const unsubscribe = await deps.redis.subscribe(roomChannel(input.roomId), (message) => {
    const notice = parseRoomNotice(message);
    if (notice && notice.seq > delivered) catchUp();
  });
  let unsubscribeLive: () => Promise<void>;
  try {
    unsubscribeLive = await deps.redis.subscribe(roomLiveChannel(input.roomId), () => checkLive());
  } catch (error) {
    await unsubscribe();
    throw error;
  }
  let left: Promise<void> | undefined;
  const leave = () => {
    left ??= (async () => {
      await Promise.all([unsubscribe(), unsubscribeLive()]);
      if (inPresence && input.streamId) {
        inPresence = false;
        await leavePresence(deps, auth, { roomId: input.roomId, streamId: input.streamId });
      }
    })();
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
  if (input.streamId && !reading) {
    try {
      inPresence = true;
      await enterPresence(deps, auth, { roomId: input.roomId, streamId: input.streamId });
    } catch (error) {
      await leave();
      throw error;
    }
  }
  deps.logger.info("room subscription started", { ...ids, lastSeenSeq: input.lastSeenSeq ?? null, lastSeq });

  return ok({
    roomId: input.roomId,
    lastSeq,
    start(target) {
      sink = target;
      // Covers the replay and anything committed between reading `lastSeq` and now.
      catchUp();
      checkLive();
    },
    checkLive,
    async stop() {
      if (!stopped) deps.logger.info("room subscription ended", { ...ids, reason: "closed" });
      stopped = true;
      await leave();
    },
  });
}
