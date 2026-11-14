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

/**
 * #1043 (review): a transcription of the listener's socket is down (a lost session, one that could not open). While it
 * is, Meet's captions are the transcript again. The mark expires on its own, so a listener that died does not keep it.
 */
const listeningDownKey = (callAgentId: string) => `call-listening-down:${callAgentId}`;
const LISTENING_DOWN_MS = 2 * 60_000;

export async function markCallListeningDown(deps: Pick<Deps, "redis" | "clock">, callAgentId: string): Promise<void> {
  const now = deps.clock.now().getTime();
  await deps.redis.addToExpiringSet(listeningDownKey(callAgentId), "1", now + LISTENING_DOWN_MS, LISTENING_DOWN_MS);
}

export async function clearCallListeningDown(deps: Pick<Deps, "redis">, callAgentId: string): Promise<void> {
  await deps.redis.removeFromExpiringSet(listeningDownKey(callAgentId), "1");
}

/** Whether the call agent's socket is open and every transcription on it is up: only then are captions dropped. */
export async function isCallHeardFromAudio(deps: Pick<Deps, "redis" | "clock">, callAgentId: string): Promise<boolean> {
  const [open, down] = await deps.redis.readExpiringSets(
    [socketKey(callAgentId), listeningDownKey(callAgentId)],
    deps.clock.now().getTime(),
  );
  return (open ?? []).length > 0 && (down ?? []).length === 0;
}
