import {
  fromPublicId,
  RealtimeHeaders,
  RealtimeQuery,
  type RealtimeReady,
  type RealtimeRoomEnded,
  type RealtimeRoomEvent,
  toPublicId,
} from "@agora/contracts";
import { type Deps, errorFields, followRoom, type RoomFollow } from "@agora/domain";
import { streamSSE } from "hono/streaming";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.routes.ts";

export type RealtimeOptions = {
  /** A comment line this often keeps proxies from closing an idle connection (ADR-0021: the host proxy cuts after 5 idle minutes, Cloudflare after 100 s). */
  heartbeatMs: number;
  /**
   * The server closes the stream after this long, before the proxy cuts it (ADR-0021: the host proxy cuts any request at 15 minutes);
   * the client reconnects from its last seq.
   */
  maxStreamMs: number;
};

export const defaultRealtimeOptions: RealtimeOptions = { heartbeatMs: 15_000, maxStreamMs: 10 * 60_000 };

/**
 * `GET /realtime`: one SSE connection per tab, following the Rooms in `room` (ADR-0005). Authentication and the
 * membership of every Room are checked before the stream opens, so a refusal is an ordinary 401 or 404.
 */
export const realtimeRoutes = (deps: Deps, options: RealtimeOptions) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", validate("query", RealtimeQuery), validate("header", RealtimeHeaders), async (c) => {
      const logger = c.get("logger");
      const subscriptions = c.req.valid("query").room;
      const lastEventId = c.req.valid("header")["last-event-id"];
      const follows: RoomFollow[] = [];
      for (const subscription of subscriptions) {
        // The browser's own reconnection sends the last id it saw; it is a seq only when one Room is followed.
        const lastSeenSeq = subscription.lastSeenSeq ?? (subscriptions.length === 1 ? lastEventId : undefined);
        const followed = await followRoom({ ...deps, logger }, c.get("auth"), {
          // The schema already checked the prefix; the conversion cannot fail here.
          roomId: fromPublicId("room", subscription.roomId) ?? "",
          lastSeenSeq,
        });
        if (!followed.ok) {
          await Promise.all(follows.map((follow) => follow.stop()));
          return problem(c, { status: 404, code: "not_found", title: "Not found" });
        }
        follows.push(followed.value);
      }

      const response = streamSSE(c, async (stream) => {
        const openedAt = performance.now();
        const closed = Promise.withResolvers<"client" | "lifetime" | "ended" | "failed">();
        stream.onAbort(() => closed.resolve("client"));
        const heartbeat = setInterval(() => void stream.write(": ping\n\n"), options.heartbeatMs);
        const lifetime = setTimeout(() => closed.resolve("lifetime"), options.maxStreamMs);
        let open = follows.length;
        // The source of the open connections metric, with "realtime stream closed".
        logger.info("realtime stream opened", { rooms: follows.length });
        // Errors inside the stream do not reach the app's onError (skill arquitetura), hence the try here.
        try {
          const ready: RealtimeReady = {
            rooms: follows.map((follow) => ({ roomId: toPublicId("room", follow.roomId), lastSeq: follow.lastSeq })),
          };
          await stream.writeSSE({ event: "ready", data: JSON.stringify(ready) });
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
              fail(_roomId, error) {
                logger.error("realtime stream failed", errorFields(error));
                closed.resolve("failed");
              },
            });
          }
          const reason = await closed.promise;
          logger.info("realtime stream closed", { reason, durationMs: Math.round(performance.now() - openedAt) });
        } catch (error) {
          logger.error("realtime stream failed", errorFields(error));
        } finally {
          clearInterval(heartbeat);
          clearTimeout(lifetime);
          await Promise.all(follows.map((follow) => follow.stop())).catch((error: unknown) => {
            logger.warn("realtime unsubscribe failed", errorFields(error));
          });
        }
      });
      // streamSSE sets "no-cache" itself; no-transform keeps a proxy in front (Cloudflare) from compressing the
      // stream, which would hold events back until a buffer fills.
      response.headers.set("Cache-Control", "no-cache, no-transform");
      return response;
    });
