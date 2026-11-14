import type { Server } from "node:http";
import { toPublicId } from "@agora/contracts";
import { CALL_AUDIO_RENEW_MS, type Deps, errorFields, followCallAudio } from "@agora/domain";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";

// #1043 (voice latency): the meeting bots' realtime audio sockets, on the API's own HTTP server. Attendee's bot opens
// one per bot (a WebSocket client) at the URL it was sent with; the agent's voice, published by the Run Worker in
// Valkey, goes down it as it is made. The host is behind this small interface, so what serves the socket can change.

/** The host of the bots' audio sockets. */
export type BotAudioHost = {
  /** Takes the WebSocket upgrades of `server` on the audio path. */
  attach(server: Server): void;
  /** Closes every open socket, for the shutdown. */
  close(): void;
};

const BOT_AUDIO_PATH = "/internal/meeting-bot/audio";
/**
 * The meeting's audio comes up the socket in frames of about 20 ms (16 kHz); nothing larger is read. The agent's voice
 * goes down, never up.
 */
const MAX_FRAME_BYTES = 256 * 1024;

type Follow = NonNullable<Awaited<ReturnType<typeof followCallAudio>>>;
/** A bot's follow of its call agent's voice, and where it sends: queued until the socket opens. */
type Link = { follow: Follow; bind(send: (message: string) => void): void };

function tellLine(deps: Deps, line: { callId: string; workspaceId: string; seq: number }) {
  deps.calls?.sessions?.tellLine(line).catch((error: unknown) => {
    deps.logger.warn("call line not told", { callId: toPublicId("call", line.callId), ...errorFields(error) });
  });
}

export function createBotAudioHost(deps: Deps): BotAudioHost {
  // A Hono app of its own: the upgrade runs only this route, never the API's session or origin middleware, and the
  // API's chain (and its client type) stays as it is.
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });
  // `ws` reads it at each upgrade; its default is 100 MiB.
  wss.options.maxPayload = MAX_FRAME_BYTES;
  const links = new WeakMap<Request, Link>();

  app.get(
    `${BOT_AUDIO_PATH}/:token`,
    async (c, next) => {
      const outbox: string[] = [];
      let target: ((message: string) => void) | null = null;
      // Checked before the upgrade: a token the API did not make gets 401 and no socket.
      const follow = await followCallAudio(
        deps,
        c.req.param("token"),
        (message) => {
          if (target === null) outbox.push(message);
          else target(message);
        },
        // #1043 (listening): a line heard from a participant's audio goes to the call's workflow, as a webhook's does.
        { onLine: (line) => tellLine(deps, line) },
      );
      if (follow === null) {
        deps.logger.warn("call audio socket refused", { reason: "token" });
        return c.body(null, 401);
      }
      links.set(c.req.raw, {
        follow,
        bind(send) {
          target = send;
          for (const queued of outbox.splice(0)) send(queued);
        },
      });
      await next();
    },
    upgradeWebSocket((c) => {
      const link = links.get(c.req.raw);
      let renewal: ReturnType<typeof setInterval> | undefined;
      return {
        onOpen(_event, ws) {
          link?.bind((message) => ws.send(message));
          renewal = setInterval(() => {
            link?.follow.renew().catch((error: unknown) => {
              deps.logger.warn("call audio socket not renewed", errorFields(error));
            });
          }, CALL_AUDIO_RENEW_MS);
        },
        // #1043 (listening): each participant's audio, transcribed with CALL_TRANSCRIPTION=audio; the meeting's mixed
        // audio, and everything without a transcriber, is dropped there.
        onMessage(event) {
          if (typeof event.data === "string") link?.follow.hear(event.data);
        },
        onClose() {
          clearInterval(renewal);
          link?.follow.stop().catch((error: unknown) => {
            deps.logger.warn("call audio socket not closed", errorFields(error));
          });
        },
      };
    }),
  );

  return {
    attach: (server) => injectWebSocket(server),
    close() {
      for (const client of wss.clients) client.terminate();
    },
  };
}
