import {
  fromPublicId,
  type RealtimeAttention,
  RealtimeHeaders,
  RealtimeHeartbeatBody,
  type RealtimeMentioned,
  type RealtimePresence,
  RealtimeQuery,
  type RealtimeReady,
  type RealtimeReconnect,
  type RealtimeRoomEnded,
  type RealtimeRoomEvent,
  type RealtimeTyping,
  RealtimeTypingBody,
  toPublicId,
} from "@agora/contracts";
import {
  type Deps,
  errorFields,
  followAttention,
  followMentions,
  followRoom,
  markActiveInApp,
  mayTalkToAgent,
  type RoomFollow,
  type RoomLiveState,
  readableCollections,
  renewPresence,
  signalTyping,
  toolAccountLabels,
} from "@agora/domain";
import { streamSSE } from "hono/streaming";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.dto.ts";

export type RealtimeOptions = {
  /** A comment line this often keeps proxies from closing an idle connection (ADR-0021: the host proxy cuts after 5 idle minutes, Cloudflare after 100 s). */
  heartbeatMs: number;
  /**
   * The server warns after this long and allows up to one more second for a replacement (ADR-0005),
   * before the proxy cuts any request at 15 minutes (ADR-0021).
   */
  maxStreamMs: number;
  /** Bounds the initial live snapshot and personal subscriptions before ready. */
  readyTimeoutMs: number;
  /** How often the stream looks for presence and typing that expired, which nobody announces (#15). */
  liveCheckMs: number;
};

export const defaultRealtimeOptions: RealtimeOptions = {
  heartbeatMs: 15_000,
  maxStreamMs: 10 * 60_000,
  liveCheckMs: 2_000,
  // #586: allow slow reads, but bound time spent connecting: the API's pings cannot unblock a stuck ready.
  readyTimeoutMs: 10_000,
};

const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;

class ReadyTimeoutError extends Error {
  constructor() {
    super("Realtime ready deadline exceeded");
    this.name = "ReadyTimeoutError";
  }
}

/**
 * `GET /realtime`: one SSE connection per tab, following the Rooms in `room` (ADR-0005). Authentication and the
 * membership of every Room are checked before the stream opens, so a refusal is an ordinary 401 or 404.
 */
type TypingAuthor = RoomLiveState["typing"][number];

/**
 * #320: a step goes out as the time since it started, by this server's clock, so a browser whose clock is off still
 * counts right from there.
 */
function toTypingAuthorDto(author: TypingAuthor, nowMs: number): RealtimeTyping["typing"][number] {
  if (author.type === "user") return { type: "user", id: toPublicId("user", author.id) };
  const id = toPublicId("agent", author.id);
  if (!author.step) return { type: "agent", id };
  const elapsedMs = Math.max(0, nowMs - author.step.startedAtMs);
  // #522: every step but a wait for another run is its kind alone.
  if (author.step.kind !== "waiting_for_run") return { type: "agent", id, step: { kind: author.step.kind, elapsedMs } };
  // #385: the agent a waiting run waits for, by its public id.
  const agentId = toPublicId("agent", author.step.agentId);
  return { type: "agent", id, step: { kind: author.step.kind, agentId, elapsedMs } };
}

export const realtimeRoutes = (deps: Deps, options: RealtimeOptions) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", validate("query", RealtimeQuery), validate("header", RealtimeHeaders), async (c) => {
      const logger = c.get("logger");
      const { room: subscriptions, stream: streamId } = c.req.valid("query");
      const lastEventId = c.req.valid("header")["last-event-id"];
      const follows: RoomFollow[] = [];
      const stopOpening = async () => {
        await Promise.all(
          follows.map(async (follow) => {
            try {
              await follow.stop();
            } catch (error) {
              // ADR-0011: cleanup must not replace the opening error before it reaches the HTTP boundary.
              logger.warn("realtime unsubscribe failed", errorFields(error));
            }
          }),
        );
      };
      for (const subscription of subscriptions) {
        // The browser's own reconnection sends the last id it saw; it is a seq only when one Room is followed.
        const lastSeenSeq = subscription.lastSeenSeq ?? (subscriptions.length === 1 ? lastEventId : undefined);
        const followed = await followRoom(
          { ...deps, toolAccountLabels, readableCollections, conversationTalk: mayTalkToAgent, logger },
          c.get("auth"),
          {
            // The schema already checked the prefix; the conversion cannot fail here.
            roomId: fromPublicId("room", subscription.roomId) ?? "",
            lastSeenSeq,
            streamId,
          },
        ).catch(async (error: unknown) => {
          // ADR-0005: earlier follows still belong to the opening request until every Room has opened.
          await stopOpening();
          throw error;
        });
        if (!followed.ok) {
          await stopOpening();
          return problem(c, NOT_FOUND);
        }
        follows.push(followed.value);
      }

      const response = streamSSE(c, async (stream) => {
        const openedAt = performance.now();
        let closeReason = "client";
        const closed = Promise.withResolvers<"client" | "lifetime" | "ended" | "failed">();
        stream.onAbort(() => closed.resolve("client"));
        // ADR-0124: while a stream of theirs is open, the person has the app open, and no browser notification goes
        // to them; the mark is renewed with each ping and expires by itself after the last stream closes.
        const active = { ...deps, logger };
        void markActiveInApp(active, c.get("auth"));
        const heartbeat = setInterval(() => {
          void stream.write(": ping\n\n");
          void markActiveInApp(active, c.get("auth"));
        }, options.heartbeatMs);
        let rotating = false;
        let drain: ReturnType<typeof setTimeout> | undefined;
        let lifetime: ReturnType<typeof setTimeout> | undefined;
        const liveCheck = setInterval(() => {
          for (const follow of follows) follow.checkLive();
        }, options.liveCheckMs);
        let open = follows.length;
        let stopMentions: (() => Promise<void>) | undefined;
        let stopAttention: (() => Promise<void>) | undefined;
        let initializationStopped = false;
        const retainSubscription = async (subscription: Promise<() => Promise<void>>) => {
          const stop = await subscription;
          // #586: a timed-out subscription may still complete; its handle missed the stream's cleanup.
          if (initializationStopped) {
            await stop();
            throw new Error("Realtime initialization already stopped");
          }
          return stop;
        };
        const readyDeadline = Promise.withResolvers<never>();
        const readyTimer = setTimeout(() => readyDeadline.reject(new ReadyTimeoutError()), options.readyTimeoutMs);
        // The source of the open connections metric, with "realtime stream closed".
        logger.info("realtime stream opened", { rooms: follows.length });
        // Errors inside the stream do not reach the app's onError (skill arquitetura), hence the try here.
        try {
          const initialize = async () => {
            const snapshot: RealtimeReady = {
              rooms: follows.map((follow) => ({ roomId: toPublicId("room", follow.roomId), lastSeq: follow.lastSeq })),
              live: await Promise.all(
                follows.map(async (follow) => {
                  const state = await follow.snapshotLive();
                  return {
                    roomId: toPublicId("room", follow.roomId),
                    present: state.present.map((userId) => toPublicId("user", userId)),
                    typing: state.typing.map((author) => toTypingAuthorDto(author, deps.clock.now().getTime())),
                  };
                }),
              ),
            };
            // #17: a mention of the person in any of their Rooms, so the list marks it without being read again.
            // Ephemeral, without `id`: the list's mark itself is computed from Postgres when it is read.
            stopMentions = await retainSubscription(
              followMentions(deps, c.get("auth"), (roomId) => {
                const data: RealtimeMentioned = { roomId: toPublicId("room", roomId) };
                void stream.writeSSE({ event: "room.mentioned", data: JSON.stringify(data) });
              }),
            );
            // #388: the pending approvals of one of their Rooms changed; only to an active member, never the request.
            stopAttention = await retainSubscription(
              followAttention(deps, c.get("auth"), (roomId, kind) => {
                const data: RealtimeAttention = { roomId: toPublicId("room", roomId), kind };
                void stream.writeSSE({ event: "room.attention", data: JSON.stringify(data) });
              }),
            );
            return snapshot;
          };
          const ready = await Promise.race([initialize(), readyDeadline.promise, closed.promise.then(() => undefined)]);
          if (!ready) return;
          clearTimeout(readyTimer);
          // ADR-0070: ready lets the client reconcile its list; later changes must already reach this stream.
          await stream.writeSSE({ event: "ready", data: JSON.stringify(ready) });
          // RealtimeReady promises the first event, even when its snapshot takes longer than the lifetime.
          lifetime = setTimeout(() => {
            rotating = true;
            logger.info("realtime stream rotating", { reason: "lifetime" });
            const data: RealtimeReconnect = { reason: "lifetime" };
            void stream
              .writeSSE({ event: "reconnect", data: JSON.stringify(data) })
              .catch(() => closed.resolve("failed"));
            // ADR-0005: keep delivering while the replacement opens; bound old clients that ignore the warning.
            drain = setTimeout(() => closed.resolve("lifetime"), 1_000);
          }, options.maxStreamMs);
          for (const follow of follows) {
            follow.start({
              async deliver(roomId, events) {
                for (const event of events) {
                  const data: RealtimeRoomEvent = { roomId: toPublicId("room", roomId), event: toRoomEventDto(event) };
                  await stream.writeSSE({ event: "room.event", id: String(event.seq), data: JSON.stringify(data) });
                }
              },
              async end(roomId, reason) {
                const data: RealtimeRoomEnded = { roomId: toPublicId("room", roomId), reason };
                await stream.writeSSE({ event: "room.ended", data: JSON.stringify(data) });
                open -= 1;
                if (open === 0) closed.resolve("ended");
              },
              // Ephemeral (ADR-0005): no `id`, so the client's last seen seq does not move.
              async presence(roomId, people) {
                const data: RealtimePresence = {
                  roomId: toPublicId("room", roomId),
                  present: people.map((userId) => toPublicId("user", userId)),
                };
                await stream.writeSSE({ event: "room.presence", data: JSON.stringify(data) });
              },
              async typing(roomId, authors) {
                const data: RealtimeTyping = {
                  roomId: toPublicId("room", roomId),
                  typing: authors.map((author) => toTypingAuthorDto(author, deps.clock.now().getTime())),
                };
                await stream.writeSSE({ event: "room.typing", data: JSON.stringify(data) });
              },
              fail(_roomId, error) {
                logger.error("realtime stream failed", errorFields(error));
                closed.resolve("failed");
              },
            });
          }
          const reason = await closed.promise;
          closeReason = rotating && reason === "client" ? "handoff" : reason;
        } catch (error) {
          closeReason = error instanceof ReadyTimeoutError ? "ready_timeout" : "error";
          logger.error("realtime stream failed", errorFields(error));
        } finally {
          initializationStopped = true;
          clearTimeout(readyTimer);
          clearInterval(heartbeat);
          clearTimeout(lifetime);
          clearTimeout(drain);
          clearInterval(liveCheck);
          logger.info("realtime stream closed", {
            reason: closeReason,
            durationMs: Math.round(performance.now() - openedAt),
          });
          await Promise.all([...follows.map((follow) => follow.stop()), stopMentions?.(), stopAttention?.()]).catch(
            (error: unknown) => {
              logger.warn("realtime unsubscribe failed", errorFields(error));
            },
          );
        }
      });
      // streamSSE sets "no-cache" itself; no-transform keeps a proxy in front (Cloudflare) from compressing the
      // stream, which would hold events back until a buffer fills.
      response.headers.set("Cache-Control", "no-cache, no-transform");
      return response;
    })
    // The heartbeat of a stream opened with `stream` (#15): the client sends it every 20 seconds. A 404 is a Room the
    // person cannot see or a stream the server no longer holds (ADR-0025); either way the client opens a new stream.
    .post("/heartbeat", validate("json", RealtimeHeartbeatBody), async (c) => {
      const { streamId, rooms } = c.req.valid("json");
      const result = await renewPresence({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        streamId,
        // The schema already checked the prefix; the conversion cannot fail here.
        roomIds: rooms.map((roomId) => fromPublicId("room", roomId) ?? ""),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
    })
    // `typing(room_id)` (#15). A signal over the rate limit is dropped, and the answer is the same.
    .post("/typing", validate("json", RealtimeTypingBody), async (c) => {
      const { roomId, typing } = c.req.valid("json");
      const result = await signalTyping({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", roomId) ?? "",
        typing,
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
    });
