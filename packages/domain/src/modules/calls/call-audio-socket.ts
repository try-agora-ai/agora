import type { Deps } from "../../deps.ts";

// #1043 (voice latency, listening): whether a bot's realtime audio socket is open on some API instance. The API marks
// it while the socket is open; the Run Worker streams the voice only to a bot that will hear it, and the API drops
// Meet's captions only while the call is heard from that socket.

const socketKey = (callAgentId: string) => `call-audio-socket:${callAgentId}`;
/** How long a socket counts as open after its last renewal; the API renews it well within this. */
const SOCKET_MS = 60_000;
/** How often the API renews an open socket. */
export const CALL_AUDIO_RENEW_MS = 20_000;

export async function markCallAudioSocket(deps: Pick<Deps, "redis" | "clock">, callAgentId: string): Promise<void> {
  const now = deps.clock.now().getTime();
  await deps.redis.addToExpiringSet(socketKey(callAgentId), "1", now + SOCKET_MS, SOCKET_MS);
}

export async function unmarkCallAudioSocket(deps: Pick<Deps, "redis">, callAgentId: string): Promise<void> {
  await deps.redis.removeFromExpiringSet(socketKey(callAgentId), "1");
}

/** Whether the bot of the call agent has its audio socket open on some API instance now. */
export async function hasCallAudioSocket(deps: Pick<Deps, "redis" | "clock">, callAgentId: string): Promise<boolean> {
  const [open] = await deps.redis.readExpiringSets([socketKey(callAgentId)], deps.clock.now().getTime());
  return (open ?? []).length > 0;
}
