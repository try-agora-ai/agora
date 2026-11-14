import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { findEventBySeq, roomChannel } from "../rooms/index.ts";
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
 * `spoken` with about how long it lasts. Played once per run, so a retried step does not say it twice. With `replyBy`,
 * it waits for the reply until then: woken by the Room's notice of the post, so the reply is spoken as soon as it is
 * written; the notice is at most once, so the run is read again every `recheckMs` too. Without it, it looks once.
 */
export async function speakCallReply(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls">,
  input: { workspaceId: string; callId: string; callAgentId: string; runId: string; replyBy?: number },
  options: { signal?: AbortSignal; recheckMs?: number } = {},
): Promise<{ status: "working" } | { status: "ended" } | { status: "spoken"; durationMs: number }> {
  const scope = { workspaceId: input.workspaceId };
  const services = deps.calls;
  const found = await findCall(deps.db, scope, input.callId);
  if (services?.speech === undefined || !found || found.state !== "active") return { status: "ended" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "ended" };
  const reply = await waitForReply(deps, auth, found.roomId, input, options);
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
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, options.recheckMs ?? RECHECK_MS));
        const done = () => {
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", done);
          resolve();
        };
        void wake.promise.then(done);
        options.signal?.addEventListener("abort", done, { once: true });
      });
    }
  } finally {
    await leave();
  }
}
