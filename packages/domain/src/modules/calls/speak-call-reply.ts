import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import { findEventBySeq } from "../rooms/index.ts";
import { readRunReplyText } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall, listCallAgents } from "./calls.repo.ts";

/** A reply as it sounds: no markdown, no citation marks, no links. */
function toSpokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[(\d+)\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** About how long a spoken text lasts, to let it finish before the call's next turn: ~14 characters a second. */
const spokenMs = (text: string) => Math.min(60_000, Math.round((text.length / 14) * 1000) + 500);

/**
 * #1043 (F4): the reply of a run of the call, spoken by its agent's bot: still `working`, `ended` without a reply, or
 * `spoken` with about how long it lasts. Played once per run, so a retried step does not say it twice.
 */
export async function speakCallReply(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  input: { workspaceId: string; callId: string; callAgentId: string; runId: string },
): Promise<{ status: "working" } | { status: "ended" } | { status: "spoken"; durationMs: number }> {
  const scope = { workspaceId: input.workspaceId };
  const services = deps.calls;
  const found = await findCall(deps.db, scope, input.callId);
  if (services?.speech === undefined || !found || found.state !== "active") return { status: "ended" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "ended" };
  const reply = await readRunReplyText(deps, auth, input.runId);
  if (reply.status !== "replied") return reply;
  const agent = (await listCallAgents(deps.db, scope, found.id)).find((one) => one.id === input.callAgentId);
  if (agent?.botRef == null || agent.state !== "in_call") return { status: "ended" };
  const text = toSpokenText(reply.text);
  if (text === "") return { status: "ended" };
  const playedKey = `call-spoken:${input.runId}`;
  // Atomic: a retried or doubled step never says the reply twice.
  const now = deps.clock.now().getTime();
  if (!(await deps.redis.addToExpiringSet(playedKey, "1", now + 86_400_000, 86_400_000))) {
    return { status: "spoken", durationMs: 0 };
  }
  const ids = { callId: toPublicId("call", found.id), runId: toPublicId("run", input.runId) };
  const seenAt = deps.clock.now();
  let firstAudioAt: Date;
  try {
    deps.logger.info("call speech requested", { ...ids, at: seenAt.toISOString(), chars: text.length });
    const mp3 = await services.speech.synthesize(text, { signal: AbortSignal.timeout(20_000) });
    firstAudioAt = deps.clock.now();
    deps.logger.info("call speech first audio", { ...ids, at: firstAudioAt.toISOString() });
    await services.meetingBot.playAudio(agent.botRef, mp3);
  } catch (error) {
    deps.logger.warn("call reply not spoken", { ...ids, ...errorFields(error) });
    return { status: "ended" };
  }
  const acceptedAt = deps.clock.now();
  const line = await findEventBySeq(deps.db, scope, found.roomId, reply.triggerSeq);
  deps.logger.info("call reply timing", {
    ...ids,
    voice: services.speech.voice,
    chars: text.length,
    ...hopTimes({
      line: line?.createdAt ?? null,
      runQueued: reply.queuedAt,
      runStarted: reply.startedAt,
      replyPosted: reply.postedAt,
      replySeen: seenAt,
      firstAudio: firstAudioAt,
      audioAccepted: acceptedAt,
    }),
  });
  return { status: "spoken", durationMs: spokenMs(text) };
}

type Hops = {
  line: Date | null;
  runQueued: Date;
  runStarted: Date | null;
  replyPosted: Date;
  replySeen: Date;
  firstAudio: Date;
  audioAccepted: Date;
};

/** Each hop's time and the time between consecutive hops; a hop that is not known is left out, with its deltas. */
function hopTimes(hops: Hops): Record<string, string | number> {
  const delta = (name: string, from: Date | null, to: Date | null) =>
    from === null || to === null ? {} : { [name]: to.getTime() - from.getTime() };
  return {
    ...(hops.line && { lineAt: hops.line.toISOString() }),
    runQueuedAt: hops.runQueued.toISOString(),
    ...(hops.runStarted && { runStartedAt: hops.runStarted.toISOString() }),
    replyPostedAt: hops.replyPosted.toISOString(),
    replySeenAt: hops.replySeen.toISOString(),
    firstAudioAt: hops.firstAudio.toISOString(),
    audioAcceptedAt: hops.audioAccepted.toISOString(),
    ...delta("lineToQueuedMs", hops.line, hops.runQueued),
    ...delta("queuedToStartedMs", hops.runQueued, hops.runStarted),
    ...delta("startedToPostedMs", hops.runStarted, hops.replyPosted),
    ...delta("postedToSeenMs", hops.replyPosted, hops.replySeen),
    ...delta("seenToFirstAudioMs", hops.replySeen, hops.firstAudio),
    ...delta("firstAudioToAcceptedMs", hops.firstAudio, hops.audioAccepted),
    ...delta("lineToAcceptedMs", hops.line, hops.audioAccepted),
  };
}
