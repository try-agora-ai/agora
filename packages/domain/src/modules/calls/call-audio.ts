import { createHmac, timingSafeEqual } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { markCallAudioSocket, unmarkCallAudioSocket } from "./call-audio-socket.ts";
import { listenToCall } from "./call-listening.ts";
import { findCall, findCallAgent } from "./calls.repo.ts";

// #1043 (voice latency): the agent's voice in a call, streamed. The meeting bot (Attendee) opens a WebSocket to the
// API for each bot, at a URL with a token only the API can make; the Run Worker publishes the reply's PCM on the call
// agent's channel in Valkey, and the API forwards each frame to that socket, in the vendor's format. While the socket
// is open the API keeps the call agent marked as reachable, so the Run Worker streams only to a bot that will hear it.

/** The Pub/Sub channel of a call agent's voice; the Redis interface adds the environment's prefix. */
export const callAudioChannel = (callAgentId: string): string => `call-audio:${callAgentId}`;
/** One frame of a reply's voice on the channel: the run, its order, 16-bit mono PCM in base64. */
export type CallAudioFrame = { runId: string; n: number; pcm: string; sampleRate: number };

/** A frame read from the channel; null for anything else. */
export function readCallAudioFrame(raw: string): CallAudioFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const runId = "runId" in value ? value.runId : undefined;
  const n = "n" in value ? value.n : undefined;
  const pcm = "pcm" in value ? value.pcm : undefined;
  const sampleRate = "sampleRate" in value ? value.sampleRate : undefined;
  return typeof runId === "string" && typeof n === "number" && typeof pcm === "string" && typeof sampleRate === "number"
    ? { runId, n, pcm, sampleRate }
    : null;
}

const mac = (secret: string, payload: string) =>
  createHmac("sha256", Buffer.from(secret, "base64")).update(`agora-call-audio:${payload}`).digest("base64url");

/** The token of a call agent's audio socket: its workspace and id, signed. Ids only, as everything that travels. */
function tokenOf(secret: string, ref: { workspaceId: string; callAgentId: string }): string {
  const payload = `${ref.workspaceId}.${ref.callAgentId}`;
  return `${payload}.${mac(secret, payload)}`;
}

/** Where the bot of `ref` opens its audio socket; none when the API has no audio socket configured. */
export function callAudioUrl(
  services: NonNullable<Deps["calls"]>,
  ref: { workspaceId: string; callAgentId: string },
): string | undefined {
  if (services.audioSocket === undefined || services.meetingBot.audioMessage === undefined) return undefined;
  return `${services.audioSocket.url.replace(/\/$/, "")}/${tokenOf(services.audioSocket.secret, ref)}`;
}

function readToken(secret: string, token: string): { workspaceId: string; callAgentId: string } | null {
  const [workspaceId, callAgentId, given, ...rest] = token.split(".");
  if (!workspaceId || !callAgentId || !given || rest.length > 0) return null;
  const expected = Buffer.from(mac(secret, `${workspaceId}.${callAgentId}`));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return { workspaceId, callAgentId };
}

/**
 * The API's side of a bot's audio socket: null when the token is not one the API made, or its call agent is not in an
 * active call; otherwise each frame published for the call agent is sent through `send`, in the vendor's format, until
 * `stop`. `renew` keeps the socket counted as open; the API calls it every `CALL_AUDIO_RENEW_MS`. #1043 (listening):
 * with a transcriber, `hear` takes what came up the socket, and each participant's turn becomes a line of the call,
 * given to `onLine` for the call's workflow.
 */
export async function followCallAudio(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "runLauncher">,
  token: string,
  send: (message: string) => void,
  options: { onLine?: (line: { callId: string; workspaceId: string; seq: number }) => void } = {},
): Promise<{ renew(): Promise<void>; stop(): Promise<void>; hear(raw: string): void } | null> {
  const services = deps.calls;
  const toMessage = services?.meetingBot.audioMessage;
  if (services?.audioSocket === undefined || toMessage === undefined) return null;
  const ref = readToken(services.audioSocket.secret, token);
  if (ref === null) return null;
  const scope = { workspaceId: ref.workspaceId };
  const agent = await findCallAgentById(deps, scope, ref.callAgentId);
  if (agent === null) return null;
  const ids = { callId: toPublicId("call", agent.callId) };
  const renew = () => markCallAudioSocket(deps, ref.callAgentId);
  const leave = await deps.redis.subscribe(callAudioChannel(ref.callAgentId), (raw) => {
    const frame = readCallAudioFrame(raw);
    if (frame === null) return;
    try {
      send(toMessage({ pcm: new Uint8Array(Buffer.from(frame.pcm, "base64")), sampleRate: frame.sampleRate }));
    } catch (error) {
      deps.logger.warn("call audio frame not sent", { ...ids, ...errorFields(error) });
      return;
    }
    // Voice latency: the hop from the voice to the bot, once per reply.
    if (frame.n === 0) {
      deps.logger.info("call audio sent to bot", {
        ...ids,
        runId: toPublicId("run", frame.runId),
        at: deps.clock.now().toISOString(),
      });
    }
  });
  const readAudio = services.meetingBot.readAudioMessage;
  const listener =
    services.transcriber === undefined || readAudio === undefined || agent.botRef === null
      ? null
      : listenToCall(
          deps,
          { workspaceId: ref.workspaceId, callId: agent.callId, callAgentId: ref.callAgentId, botRef: agent.botRef },
          services.transcriber,
          (line) => options.onLine?.(line),
        );
  await renew();
  deps.logger.info("call audio socket opened", { ...ids, listening: listener !== null });
  return {
    renew,
    hear(raw) {
      if (listener === null || readAudio === undefined) return;
      const audio = readAudio(raw);
      if (audio !== null) listener.hear(audio);
    },
    async stop() {
      listener?.close();
      await leave();
      await unmarkCallAudioSocket(deps, ref.callAgentId);
      deps.logger.info("call audio socket closed", ids);
    },
  };
}

async function findCallAgentById(
  deps: Pick<Deps, "db">,
  scope: { workspaceId: string },
  callAgentId: string,
): Promise<{ callId: string; botRef: string | null } | null> {
  const agent = await findCallAgent(deps.db, scope, callAgentId);
  if (agent === undefined) return null;
  const found = await findCall(deps.db, scope, agent.callId);
  return found?.state === "active" ? { callId: found.id, botRef: agent.botRef } : null;
}
