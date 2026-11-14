import { createHmac, timingSafeEqual } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { findCall, findCallAgent } from "./calls.repo.ts";

// #1043 (voice latency): the agent's voice in a call, streamed. The meeting bot (Attendee) opens a WebSocket to the
// API for each bot, at a URL with a token only the API can make; the Run Worker publishes the reply's PCM on the call
// agent's channel in Valkey, and the API forwards each frame to that socket, in the vendor's format. While the socket
// is open the API keeps the call agent marked as reachable, so the Run Worker streams only to a bot that will hear it.

/** The Pub/Sub channel of a call agent's voice; the Redis interface adds the environment's prefix. */
export const callAudioChannel = (callAgentId: string): string => `call-audio:${callAgentId}`;
const socketKey = (callAgentId: string) => `call-audio-socket:${callAgentId}`;
/** How long a socket counts as open after its last renewal; the API renews it well within this. */
const SOCKET_MS = 60_000;
/** How often the API renews an open socket. */
export const CALL_AUDIO_RENEW_MS = 20_000;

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

/** Whether the bot of the call agent has its audio socket open on some API instance now. */
export async function hasCallAudioSocket(deps: Pick<Deps, "redis" | "clock">, callAgentId: string): Promise<boolean> {
  const [open] = await deps.redis.readExpiringSets([socketKey(callAgentId)], deps.clock.now().getTime());
  return (open ?? []).length > 0;
}

/**
 * The API's side of a bot's audio socket: null when the token is not one the API made, or its call agent is not in an
 * active call; otherwise each frame published for the call agent is sent through `send`, in the vendor's format, until
 * `stop`. `renew` keeps the socket counted as open; the API calls it every `CALL_AUDIO_RENEW_MS`.
 */
export async function followCallAudio(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  token: string,
  send: (message: string) => void,
): Promise<{ renew(): Promise<void>; stop(): Promise<void> } | null> {
  const services = deps.calls;
  const toMessage = services?.meetingBot.audioMessage;
  if (services?.audioSocket === undefined || toMessage === undefined) return null;
  const ref = readToken(services.audioSocket.secret, token);
  if (ref === null) return null;
  const scope = { workspaceId: ref.workspaceId };
  const agent = await findCallAgentById(deps, scope, ref.callAgentId);
  if (agent === null) return null;
  const ids = { callId: toPublicId("call", agent.callId) };
  const renew = async () => {
    const now = deps.clock.now().getTime();
    await deps.redis.addToExpiringSet(socketKey(ref.callAgentId), "1", now + SOCKET_MS, SOCKET_MS);
  };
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
  await renew();
  deps.logger.info("call audio socket opened", ids);
  return {
    renew,
    async stop() {
      await leave();
      await deps.redis.removeFromExpiringSet(socketKey(ref.callAgentId), "1");
      deps.logger.info("call audio socket closed", ids);
    },
  };
}

async function findCallAgentById(
  deps: Pick<Deps, "db">,
  scope: { workspaceId: string },
  callAgentId: string,
): Promise<{ callId: string } | null> {
  const agent = await findCallAgent(deps.db, scope, callAgentId);
  if (agent === undefined) return null;
  const found = await findCall(deps.db, scope, agent.callId);
  return found?.state === "active" ? { callId: found.id } : null;
}
