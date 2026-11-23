import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { roomChannel } from "../rooms/index.ts";
import { readRunReplyText } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall, listCallAgents } from "./calls.repo.ts";
import { toSpokenText } from "./spoken-text.ts";

/** About how long a spoken text lasts: ~14 characters a second, and a little more. */
const spokenMs = (text: string) => Math.round((text.length / 14) * 1000) + 1_000;
/** How long a reply handed to the voice bridge waits for it to be taken; past it, it is not said. */
const HANDED_TTL_SECONDS = 30;
/** The most the call waits beyond the reply's length for the bridge to take it and say it. */
const BRIDGE_MARGIN_MS = 15_000;

/**
 * #1217: the replies of the call waiting for the voice bridge, by run: the set of their runs, and each one's ids
 * (never the text, ADR-0014). One key per run, so a step retried late never takes the place of a newer reply.
 */
export const handedRunsKey = (callId: string) => `call-speech-runs:${callId}`;
export const handedSpeechKey = (runId: string) => `call-speech:${runId}`;
/** #1217: where a wait of the voice bridge for the call's next reply is woken. */
export const handedSpeechChannel = (callId: string) => `call-speech:${callId}`;

/** #1217: what is kept of a reply handed to the voice bridge: ids and when, never what it says. */
export type HandedSpeech = { runId: string; callAgentId: string; agentId: string; handedAt: number };

/** Reads what `speakCallReply` kept; undefined for anything else, which is then not said. */
export function readHandedSpeech(raw: string): HandedSpeech | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const fields = new Map<string, unknown>(Object.entries(value));
  const [runId, callAgentId, agentId, handedAt] = ["runId", "callAgentId", "agentId", "handedAt"].map((key) =>
    fields.get(key),
  );
  if (typeof runId !== "string" || typeof callAgentId !== "string" || typeof agentId !== "string") return undefined;
  if (typeof handedAt !== "number") return undefined;
  return { runId, callAgentId, agentId, handedAt };
}

/**
 * #1043 (F4), #1217 (ADR-0140): the reply of a run of a call (inside a Room or, #1255, an external meeting), handed to the voice bridge, which says it
 * in its agent's voice: still `working`, `ended` without a reply (or the agent is not in the call), or `handed`, with
 * the most the call should wait for the bridge to say it. Handed once per run, so a retried step does not say it
 * twice. With `replyBy`, it waits for the reply until then: woken by the Room's notice of the post, so the reply is
 * handed as soon as it is written; the notice is at most once, so the run is read again every `recheckMs` too.
 */
export async function speakCallReply(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  input: { workspaceId: string; callId: string; callAgentId: string; runId: string; replyBy?: number },
  options: { signal?: AbortSignal; recheckMs?: number } = {},
): Promise<{ status: "working" } | { status: "ended" } | { status: "handed"; maxMs: number }> {
  const scope = { workspaceId: input.workspaceId };
  const found = await findCall(deps.db, scope, input.callId);
  // #1255: an external meeting's call is said by the bridge too, in the call's room the gateway carries to the meeting.
  if (found?.state !== "active") return { status: "ended" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "ended" };
  const reply = await waitForReply(deps, auth, found.roomId, input, options);
  if (reply.status !== "replied") return reply;
  const agent = (await listCallAgents(deps.db, scope, found.id)).find((one) => one.id === input.callAgentId);
  if (agent?.state !== "in_call") return { status: "ended" };
  const text = toSpokenText(reply.text);
  if (text === "") return { status: "ended" };
  const maxMs = spokenMs(text) + BRIDGE_MARGIN_MS;
  const now = deps.clock.now().getTime();
  const handedKey = `call-handed:${input.runId}`;
  // A retried or doubled step does not hand the reply again once it was handed; it is marked only after the hand-off,
  // so a step that failed in between hands it on its retry. The bridge says a run's reply once, should both get in.
  if ((await deps.redis.get(handedKey)) !== null) return { status: "handed", maxMs };
  const handed: HandedSpeech = { runId: input.runId, callAgentId: agent.id, agentId: agent.agentId, handedAt: now };
  const ttlMs = HANDED_TTL_SECONDS * 1000;
  await deps.redis.putExpiring(handedSpeechKey(input.runId), JSON.stringify(handed), HANDED_TTL_SECONDS);
  await deps.redis.addToExpiringSet(handedRunsKey(found.id), input.runId, now + ttlMs, 2 * ttlMs);
  await deps.redis.publish(handedSpeechChannel(found.id), "1");
  await deps.redis.putExpiring(handedKey, "1", 86_400);
  deps.logger.info("call reply handed", {
    callId: toPublicId("call", found.id),
    runId: toPublicId("run", input.runId),
    agentId: toPublicId("agent", agent.agentId),
    chars: text.length,
  });
  return { status: "handed", maxMs };
}

/** How often a wait for a reply reads the run again, in case the Room's notice of its post was lost. */
const RECHECK_MS = 1_000;

async function waitForReply(
  deps: Pick<Deps, "db" | "redis" | "clock">,
  auth: AuthContext,
  roomId: string,
  input: { runId: string; replyBy?: number },
  options: { signal?: AbortSignal; recheckMs?: number },
) {
  if (input.replyBy === undefined) return readRunReplyText(deps, auth, input.runId);
  const replyBy = input.replyBy;
  let wake = Promise.withResolvers<void>();
  // Subscribed before the first read: a post between the two still wakes the wait.
  const leave = await deps.redis.subscribe(roomChannel(roomId), () => wake.resolve());
  try {
    for (;;) {
      wake = Promise.withResolvers<void>();
      const reply = await readRunReplyText(deps, auth, input.runId);
      const left = replyBy - deps.clock.now().getTime();
      if (reply.status !== "working" || left <= 0 || options.signal?.aborted) return reply;
      await waitAtMost(wake.promise, Math.min(left, options.recheckMs ?? RECHECK_MS), options.signal);
    }
  } finally {
    await leave();
  }
}

/** Resolves when `woken` does, after `ms`, or on `signal`, whichever comes first. */
export function waitAtMost(woken: Promise<void>, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    void woken.then(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}
