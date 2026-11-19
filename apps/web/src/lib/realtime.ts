import {
  RealtimeAttention,
  RealtimeMentioned,
  RealtimePresence,
  RealtimeReady,
  RealtimeReconnect,
  RealtimeRoomEnded,
  RealtimeRoomEvent,
  RealtimeTyping,
  type RoomEvent,
} from "@agora/contracts";

/** `offline`: no realtime connection now; it is being reopened on its own. `idle`: no Room followed, nothing to open. */
export type RealtimeStatus = "connecting" | "open" | "offline" | "idle";

/** The part of the browser's EventSource used here; tests pass a fake. */
type EventSourceLike = {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
  onerror: ((event: Event) => unknown) | null;
};

/** One Room as the tab follows it. */
export type RoomFollower = {
  /** The `last_seen_seq` to send when (re)connecting; `undefined` asks for only what comes next. */
  position(): number | undefined;
  /** The end of the replay advertised by ready; it never advances the Room's applied cursor. */
  replay?(through: number): void;
  event(event: RoomEvent): void;
  /**
   * The person is no longer an active member: the Room is not followed anymore. `suspended` when they lost access to a
   * Collection it requires (#304), `not_a_member` otherwise.
   */
  ended(reason: RealtimeRoomEnded["reason"]): void;
  /** Who is writing in the Room now, never the person themself; empty as soon as the connection closes (#15). */
  typing?(authors: RealtimeTyping["typing"]): void;
  /** The people present in the Room now, the person included; empty as soon as the connection closes (#15). */
  presence?(people: RealtimePresence["present"]): void;
};

/** What the tab tells the API besides opening the connection (#15); `lib/api.ts` sends them. */
type RealtimeSignals = {
  /**
   * The connection `streamId` is alive: the person stays present in these Rooms. `stream_gone`: the server no longer
   * holds it (ADR-0025); anything else, a failure included, is `kept`.
   */
  heartbeat(streamId: string, rooms: string[]): Promise<"kept" | "stream_gone">;
  typing(roomId: string, typing: boolean): void;
};

/** Where the realtime endpoint answers, on the same origin as the web (see `lib/api.ts`). */
const REALTIME_URL = "/api/realtime";
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;
// #15: the server keeps a presence 45 s after the last beat.
const HEARTBEAT_MS = 20_000;

function parse<T>(schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } }, raw: string) {
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The tab's one realtime connection (ADR-0005, #13), shared by every Room it follows. When the Rooms change or the
 * connection drops, it opens a new one carrying each Room's position, so the server sends exactly what is missing.
 * It reconnects itself, with growing waits, instead of the browser's fixed retry: the position of each Room is in
 * the address, and the browser would reuse the old one. With `signals`, each connection counts as the person's presence
 * in its Rooms (#15): it carries an id of its own and beats while open. Without them, it only watches.
 */
export function createRealtime({
  open = (url: string): EventSourceLike => new EventSource(url),
  signals,
}: {
  open?: (url: string) => EventSourceLike;
  signals?: RealtimeSignals;
} = {}) {
  const followers = new Map<string, RoomFollower>();
  const listeners = new Set<(status: RealtimeStatus) => void>();
  const attentionListeners = new Set<(roomId: string, kind: RealtimeAttention["kind"]) => void>();
  const mentionListeners = new Set<(roomId: string) => void>();
  let source: EventSourceLike | undefined;
  let retiring: EventSourceLike | undefined;
  const delivered = new Map<string, number>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let beat: ReturnType<typeof setTimeout> | undefined;
  let wait = FIRST_WAIT_MS;
  let reopenQueued = false;
  let status: RealtimeStatus = "idle";

  const setStatus = (next: RealtimeStatus) => {
    status = next;
    for (const listener of listeners) listener(next);
  };

  function close() {
    if (source) {
      // ADR-0025: ephemeral state is trustworthy only while connected; ready supplies the next complete snapshot.
      for (const follower of followers.values()) {
        follower.typing?.([]);
        follower.presence?.([]);
      }
    }
    retiring?.close();
    retiring = undefined;
    source?.close();
    source = undefined;
    if (retry) clearTimeout(retry);
    retry = undefined;
    if (beat) clearTimeout(beat);
    beat = undefined;
  }

  function beatEvery(streamId: string, current: EventSourceLike) {
    beat = setTimeout(() => {
      void signals?.heartbeat(streamId, [...followers.keys()]).then((answer) => {
        // ADR-0025: the heartbeat never makes a stream present again; only opening one does. An answer about a
        // connection already replaced changes nothing.
        if (answer === "stream_gone" && source === current) connect();
      });
      beatEvery(streamId, current);
    }, HEARTBEAT_MS);
  }

  function connect(planned = false) {
    if (planned) retiring = source;
    else {
      close();
      delivered.clear();
    }
    if (followers.size === 0) {
      if (status !== "idle") setStatus("idle");
      return;
    }
    const query = new URLSearchParams();
    for (const [roomId, follower] of followers) {
      const position = Math.max(follower.position() ?? -1, delivered.get(roomId) ?? -1);
      query.append("room", position < 0 ? roomId : `${roomId}:${position}`);
    }
    // A new id per connection: the clean close of the old one must not take the new one's presence away.
    const streamId = signals ? crypto.randomUUID() : undefined;
    if (streamId) query.append("stream", streamId);
    const current = open(`${REALTIME_URL}?${query}`);
    source = current;
    if (!planned) setStatus("connecting");
    const listen = (type: string, listener: (event: MessageEvent) => void) => {
      current.addEventListener(type, (event) => {
        if (source === current || retiring === current) listener(event);
      });
    };
    listen("ready", (message) => {
      if (source !== current) return;
      const data = parse(RealtimeReady, message.data);
      // Without a history cursor, the initial ready is the baseline for writes during the next handoff.
      for (const room of data?.rooms ?? []) {
        if (followers.get(room.roomId)?.position() === undefined && !delivered.has(room.roomId))
          delivered.set(room.roomId, room.lastSeq);
      }
      if (data) {
        const replayEnds = new Map(data.rooms.map((room) => [room.roomId, room.lastSeq]));
        // #465: an omitted Room has no advertised replay; release the offline fallback without moving its cursor.
        for (const [roomId, follower] of followers)
          follower.replay?.(replayEnds.get(roomId) ?? follower.position() ?? 0);
      }
      retiring?.close();
      retiring = undefined;
      // ADR-0005: the replacement owns a complete snapshot, including expirations during the overlap.
      for (const room of data?.live ?? []) {
        const follower = followers.get(room.roomId);
        follower?.presence?.(room.present);
        follower?.typing?.(room.typing);
      }
      if (beat) clearTimeout(beat);
      wait = FIRST_WAIT_MS;
      if (status !== "open") setStatus("open");
      if (streamId) beatEvery(streamId, current);
    });
    listen("room.typing", (message) => {
      const data = parse(RealtimeTyping, message.data);
      if (data) followers.get(data.roomId)?.typing?.(data.typing);
    });
    listen("room.presence", (message) => {
      const data = parse(RealtimePresence, message.data);
      if (data) followers.get(data.roomId)?.presence?.(data.present);
    });
    listen("room.event", (message) => {
      const data = parse(RealtimeRoomEvent, message.data);
      if (!data) return;
      const follower = followers.get(data.roomId);
      const position = Math.max(delivered.get(data.roomId) ?? -1, follower?.position() ?? -1);
      // ADR-0005: both streams can deliver the same seq while the replacement catches up.
      if (follower && data.event.seq > position) {
        delivered.set(data.roomId, data.event.seq);
        follower.event(data.event);
      }
    });
    // #17: a mention of the person in any of their Rooms, followed by this connection or not.
    listen("room.mentioned", (message) => {
      const data = parse(RealtimeMentioned, message.data);
      if (data) for (const listener of mentionListeners) listener(data.roomId);
    });
    listen("room.attention", (message) => {
      const data = parse(RealtimeAttention, message.data);
      if (data) for (const listener of attentionListeners) listener(data.roomId, data.kind);
    });
    listen("room.ended", (message) => {
      const data = parse(RealtimeRoomEnded, message.data);
      const follower = data && followers.get(data.roomId);
      if (!data || !follower) return;
      // The server already stopped this Room; the next connection leaves it out.
      followers.delete(data.roomId);
      follower.ended(data.reason);
    });
    listen("reconnect", (message) => {
      if (source === current && !retiring && parse(RealtimeReconnect, message.data)) connect(true);
    });
    current.onerror = () => {
      if (retiring === current) {
        retiring.close();
        retiring = undefined;
        return;
      }
      if (source !== current) return;
      close();
      setStatus("offline");
      retry = setTimeout(connect, wait);
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    };
  }

  /** Several follows in the same moment (a render) open one connection. */
  function reopen() {
    if (reopenQueued) return;
    reopenQueued = true;
    queueMicrotask(() => {
      reopenQueued = false;
      connect();
    });
  }

  return {
    /** Follows a Room until the returned function is called. */
    follow(roomId: string, follower: RoomFollower): () => void {
      followers.set(roomId, follower);
      reopen();
      return () => {
        if (followers.get(roomId) !== follower) return;
        followers.delete(roomId);
        reopen();
      };
    },
    /** `typing(room_id)`: the composer of the Room started or goes on being written (`true`), or was emptied. */
    typing(roomId: string, typing: boolean): void {
      signals?.typing(roomId, typing);
    },
    /**
     * Opens a connection now instead of at the next attempt, and starts the waits over (#122, "Try now"). `false`:
     * there was nothing to reopen, the connection being open or no Room followed.
     */
    retryNow(): boolean {
      if (status === "open" || status === "idle") return false;
      wait = FIRST_WAIT_MS;
      connect();
      return true;
    },
    /**
     * Like `retryNow`, but also replaces a connection taken as open: back on the network, the old one may have died
     * without an error (#122). `false`: no Room followed.
     */
    reconnectNow(): boolean {
      if (followers.size === 0) return false;
      wait = FIRST_WAIT_MS;
      connect();
      return true;
    },
    /**
     * Pending approvals or working runs changed in one of the active member's Rooms, or the other person wrote in their
     * direct message (#1161); no content travels here.
     */
    onAttention(listener: (roomId: string, kind: RealtimeAttention["kind"]) => void): () => void {
      attentionListeners.add(listener);
      return () => attentionListeners.delete(listener);
    },
    /**
     * Hears each mention of the person (#17), in any of their Rooms, while a connection is open. With no Room followed
     * there is no connection: Work reads the list again on focus and every 30 seconds instead.
     */
    onMention(listener: (roomId: string) => void): () => void {
      mentionListeners.add(listener);
      return () => mentionListeners.delete(listener);
    },
    onStatus(listener: (status: RealtimeStatus) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type Realtime = ReturnType<typeof createRealtime>;
