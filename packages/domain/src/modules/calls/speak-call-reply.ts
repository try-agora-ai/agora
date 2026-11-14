import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import type { SpeechSession } from "../../ports/speech-stream.ts";
import { findEventBySeq, roomChannel } from "../rooms/index.ts";
import { readRunReplyText } from "../runs/index.ts";
import { type CallAudioFrame, callAudioChannel } from "./call-audio.ts";
import { hasCallAudioSocket } from "./call-audio-socket.ts";
import { starterOf } from "./call-view.ts";
import { findCall, listCallAgents } from "./calls.repo.ts";
import { sentencesOf, toSpokenText } from "./spoken-text.ts";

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
  if (services === undefined || !found || found.state !== "active") return { status: "ended" };
  if (services.speech === undefined && services.speechStream === undefined) return { status: "ended" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "ended" };
  // Voice latency: streamed only to a bot whose audio socket is open; the voice's connection opens while the reply is
  // still being written, off its path.
  const stream = services.speechStream;
  const opening =
    stream !== undefined && (await hasCallAudioSocket(deps, input.callAgentId))
      ? stream.open(options.signal === undefined ? {} : { signal: options.signal }).catch((error: unknown) => {
          deps.logger.warn("call voice not opened", { callId: toPublicId("call", found.id), ...errorFields(error) });
          return null;
        })
      : null;
  try {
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
    deps.logger.info("call speech requested", { ...ids, at: seenAt.toISOString(), chars: text.length });
    const session = opening === null ? null : await opening;
    let said: Said;
    try {
      if (session !== null && stream !== undefined) {
        said = { ...(await streamReply(deps, session, { ...input, text })), voice: stream.voice, mode: "stream" };
      } else if (services.speech !== undefined) {
        const mp3 = await services.speech.synthesize(text, { signal: AbortSignal.timeout(20_000) });
        const firstAudioAt = deps.clock.now();
        await services.meetingBot.playAudio(agent.botRef, mp3);
        said = {
          firstAudioAt,
          acceptedAt: deps.clock.now(),
          durationMs: spokenMs(text),
          voice: services.speech.voice,
          mode: "file",
        };
      } else {
        return { status: "ended" };
      }
    } catch (error) {
      deps.logger.warn("call reply not spoken", { ...ids, ...errorFields(error) });
      return { status: "ended" };
    }
    deps.logger.info("call speech first audio", { ...ids, at: said.firstAudioAt.toISOString(), mode: said.mode });
    const line = await findEventBySeq(deps.db, scope, found.roomId, reply.triggerSeq);
    deps.logger.info("call reply timing", {
      ...ids,
      voice: said.voice,
      mode: said.mode,
      chars: text.length,
      spokenMs: said.durationMs,
      ...hopTimes({
        line: line?.createdAt ?? null,
        runQueued: reply.queuedAt,
        runStarted: reply.startedAt,
        replyPosted: reply.postedAt,
        replySeen: seenAt,
        firstAudio: said.firstAudioAt,
        audioAccepted: said.acceptedAt,
      }),
    });
    return { status: "spoken", durationMs: said.durationMs };
  } finally {
    (await opening)?.close();
  }
}

type Said = { firstAudioAt: Date; acceptedAt: Date; durationMs: number; voice: string; mode: "stream" | "file" };

/** What the bot has buffered when the next turn may begin: a little more than the audio itself. */
const TAIL_MS = 500;

/**
 * Says the reply sentence by sentence, each frame published on the call agent's audio channel as it comes (the API
 * forwards it to the bot). Each sentence is padded with silence to Attendee's 100 ms slices: a tail shorter than a
 * slice is dropped when the next audio comes more than 150 ms later. `acceptedAt` is when the first frame was published.
 */
async function streamReply(
  deps: Pick<Deps, "redis" | "clock">,
  session: SpeechSession,
  input: { callAgentId: string; runId: string; text: string },
): Promise<Omit<Said, "voice" | "mode">> {
  let n = 0;
  let firstAudioAt: Date | null = null;
  let acceptedAt: Date | null = null;
  let seconds = 0;
  const publish = async (pcm: Uint8Array, sampleRate: number) => {
    const frame: CallAudioFrame = { runId: input.runId, n, pcm: Buffer.from(pcm).toString("base64"), sampleRate };
    n += 1;
    await deps.redis.publish(callAudioChannel(input.callAgentId), JSON.stringify(frame));
  };
  for (const sentence of sentencesOf(input.text)) {
    let bytes = 0;
    let sampleRate = 0;
    for await (const chunk of session.say([sentence], { signal: AbortSignal.timeout(20_000) })) {
      firstAudioAt ??= deps.clock.now();
      await publish(chunk.pcm, chunk.sampleRate);
      acceptedAt ??= deps.clock.now();
      bytes += chunk.pcm.length;
      sampleRate = chunk.sampleRate;
    }
    if (sampleRate === 0) continue;
    const slice = (sampleRate * 2) / 10;
    const pad = (slice - (bytes % slice)) % slice;
    if (pad > 0) await publish(new Uint8Array(pad), sampleRate);
    seconds += (bytes + pad) / (sampleRate * 2);
  }
  if (firstAudioAt === null || acceptedAt === null) throw new Error("The voice said nothing");
  return { firstAudioAt, acceptedAt, durationMs: Math.round(seconds * 1000) + TAIL_MS };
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
