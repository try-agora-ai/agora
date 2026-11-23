import type { BridgeSpeechResponse } from "@agora/contracts";
import { errorFields, type Logger } from "@agora/domain/logger";
import { type CallReplyHop, recordCallReplyHop } from "@agora/telemetry";
import type { AgentVoice } from "../ports/media-room.ts";
import type { StreamingSpeech } from "../ports/speech-stream.ts";
import { sentencesOf } from "./sentences.ts";

type SpeechOutcome = "spoken" | "interrupted" | "failed";

/** An agent in the call: its track, and the voice it speaks in. */
export type Speaker = { track: AgentVoice; voice: string };

export type CallFloor = {
  /**
   * Says a reply in its agent's voice. The floor is one per call: while a reply is said, another one asked waits for
   * it, so two agents never sound at once.
   */
  say(speech: BridgeSpeechResponse, speaker: Speaker | undefined, receivedAt: number): Promise<SpeechOutcome>;
  /** A person began to speak: the reply being said stops at once, and the ones waiting are not said. */
  cut(participant: string): void;
  /** The end of a person's question that became the line `seq`, by the bridge's clock: where the latency starts. */
  heard(seq: number, speechEndedAt: number): void;
};

/** How many of the latest lines keep the time their speech ended: a reply answers one of the last few. */
const HEARD_LINES = 50;
/** The most a sentence may take to sound before the reply is given up: a voice that hangs does not hold the floor. */
const SENTENCE_TIMEOUT_MS = 20_000;

/**
 * #1217 (ADR-0117, ADR-0140): the floor of one call in the voice bridge. The call's workflow already lets one agent
 * reply to each line; the floor is what makes it true in the room: one voice at a time, and a person who starts to
 * speak takes the floor back. Interrupting is only stopping our audio: the buffered voice is dropped, so it goes quiet
 * within a frame. The latency is logged and recorded hop by hop, never the text.
 *
 * #1218 plugs in here: a speech-to-speech voice says the reply instead of `StreamingSpeech`, under the same floor.
 */
export function createCallFloor(deps: {
  speech: StreamingSpeech;
  logger: Logger;
  now: () => number;
  ids: { callId: string };
}): CallFloor {
  const heardEnds = new Map<number, number>();
  let saying: { cut(): void } | null = null;
  /** Bumped by every cut: a reply waiting for the floor when a person spoke is not said after it. */
  let cuts = 0;
  let queue: Promise<unknown> = Promise.resolve();

  async function sayNow(speech: BridgeSpeechResponse, speaker: Speaker, receivedAt: number): Promise<SpeechOutcome> {
    const ids = { ...deps.ids, runId: speech.runId, agentId: speech.agentId };
    const voice = speaker.track;
    const control = new AbortController();
    let interrupted = false;
    let firstAudioAt: number | null = null;
    saying = {
      cut() {
        interrupted = true;
        control.abort();
        voice.cut();
      },
    };
    let session: Awaited<ReturnType<StreamingSpeech["open"]>> | null = null;
    try {
      session = await deps.speech.open({ voice: speaker.voice, signal: control.signal });
      for (const sentence of sentencesOf(speech.text)) {
        if (interrupted) break;
        const signal = AbortSignal.any([control.signal, AbortSignal.timeout(SENTENCE_TIMEOUT_MS)]);
        for await (const chunk of session.say([sentence], { signal })) {
          if (interrupted) break;
          firstAudioAt ??= deps.now();
          await voice.play(chunk.pcm, chunk.sampleRate);
        }
      }
      if (!interrupted) await voice.finished();
    } catch (error) {
      if (!interrupted) {
        voice.cut();
        deps.logger.warn("call reply not spoken", { ...ids, ...errorFields(error) });
        return "failed";
      }
    } finally {
      session?.close();
      saying = null;
    }
    const outcome = interrupted ? "interrupted" : "spoken";
    logLatency(speech, speaker, ids, { outcome, receivedAt, firstAudioAt });
    return outcome;
  }

  function logLatency(
    speech: BridgeSpeechResponse,
    speaker: Speaker,
    ids: Record<string, string>,
    at: { outcome: SpeechOutcome; receivedAt: number; firstAudioAt: number | null },
  ) {
    const time = (iso: string | null) => (iso === null ? null : Date.parse(iso));
    const points = {
      speechEnded: heardEnds.get(speech.triggerSeq) ?? null,
      line: time(speech.times.lineAt),
      queued: time(speech.times.runQueuedAt),
      started: time(speech.times.runStartedAt),
      posted: time(speech.times.replyPostedAt),
      handed: time(speech.times.handedAt),
      received: at.receivedAt,
      firstAudio: at.firstAudioAt,
    };
    const hops: Array<[CallReplyHop, number]> = [];
    const hop = (name: CallReplyHop, from: number | null, to: number | null) => {
      if (from !== null && to !== null) hops.push([name, to - from]);
    };
    hop("speech_to_line", points.speechEnded, points.line);
    hop("line_to_queued", points.line, points.queued);
    hop("queued_to_started", points.queued, points.started);
    hop("started_to_posted", points.started, points.posted);
    hop("posted_to_handed", points.posted, points.handed);
    hop("handed_to_received", points.handed, points.received);
    hop("received_to_first_audio", points.received, points.firstAudio);
    hop("total", points.speechEnded, points.firstAudio);
    // call-latency: from the end of the question to the first sound, hop by hop; ids and times only.
    deps.logger.info("call reply spoken", {
      ...ids,
      outcome: at.outcome,
      model: deps.speech.model,
      voice: speaker.voice,
      ...Object.fromEntries(
        hops.map(([name, ms]) => [`${name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())}Ms`, ms]),
      ),
    });
    if (at.firstAudioAt === null) return;
    for (const [name, ms] of hops) recordCallReplyHop(name, ms);
  }

  return {
    say(speech, speaker, receivedAt) {
      const asked = cuts;
      const turn = queue.then(async (): Promise<SpeechOutcome> => {
        if (speaker === undefined) return "failed";
        // A person spoke while this reply waited: its moment passed.
        if (cuts !== asked) return "interrupted";
        return sayNow(speech, speaker, receivedAt);
      });
      queue = turn.catch(() => undefined);
      return turn;
    },
    cut(participant) {
      cuts += 1;
      if (saying === null) return;
      deps.logger.info("call reply cut", { ...deps.ids, participant });
      saying.cut();
    },
    heard(seq, speechEndedAt) {
      heardEnds.set(seq, speechEndedAt);
      for (const old of heardEnds.keys()) {
        if (heardEnds.size <= HEARD_LINES) break;
        heardEnds.delete(old);
      }
    },
  };
}
