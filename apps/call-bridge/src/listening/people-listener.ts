import { errorFields, type Logger } from "@agora/domain/logger";
import type { HeardAudio } from "../ports/media-room.ts";
import {
  type SpeechTranscriber,
  SpeechTranscriberError,
  type TranscriptionSession,
} from "../ports/speech-transcriber.ts";
import { VoiceActivity } from "./voice-activity.ts";

// #1216 (ADR-0140): the people of a call heard each on their own track. Per person: our VAD finds where a turn ends,
// the turn's audio goes to a transcription session while they talk, and the commit's text (~0.5 s later) is a turn of
// theirs, by the identity of their track. Nothing of the audio or the text goes to the logs (ADR-0014).

/** A turn a person spoke, transcribed. The times are the bridge's clock, in ms. */
export type HeardTurn = {
  identity: string;
  /** Names the turn for good: a turn sent again to the API is written once. */
  key: string;
  text: string;
  durationMs: number;
  speechEndedAt: number;
  committedAt: number;
  transcribedAt: number;
  /** #1219: the turn's place among all the turns heard: a later turn has a greater one, whenever its text comes. */
  order: number;
  /** #1219: the person was already saying their next turn when this one's text came, or it is being transcribed. */
  continues: boolean;
};

/** How much of a person's audio waits while their session opens; past it, the oldest is dropped (5 s at 24 kHz). */
const MAX_WAITING_BYTES = 24_000 * 2 * 5;
/** A person silent this long has their session closed; their next word opens another. */
const IDLE_MS = 5 * 60_000;
/**
 * #1267: a person whose session was lost or could not be opened is tried again after a wait that doubles with each
 * failure in a row, from the first to the most; the audio that comes during the wait opens nothing. Without it a wrong
 * key on a deploy reopened the session on every chunk of audio (6 in 20 s in the #1219 test).
 */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/**
 * #1267: the codes (of the closed list in `realtime-socket.ts`) that trying again does not mend: a key refused, a
 * model that does not exist. One of them stops the listening of the whole call, since every session shares the key
 * and the model; a deploy with the right ones starts the bridge again.
 */
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  "INVALID_API_KEY",
  "AUTHENTICATION_ERROR",
  "PERMISSION_ERROR",
  "INSUFFICIENT_PERMISSIONS",
  "INSUFFICIENT_QUOTA",
  "MODEL_NOT_FOUND",
  "INVALID_MODEL",
  "MODEL_NOT_AVAILABLE",
  "UNSUPPORTED_MODEL",
]);
/**
 * The silence that ends a turn. Measured on pt-BR speech (#1043, 2026-11-14): 400 ms split a sentence at a comma's
 * pause into two lines, so the agent would hear half a question; 600 ms kept every sentence whole, for ~150 ms more.
 */
const TURN_SILENCE_MS = 600;

type Person =
  | { kind: "opening"; waiting: HeardAudio[] }
  | { kind: "failed"; until: number }
  | { kind: "live"; session: TranscriptionSession; vad: VoiceActivity; lastAt: number };

export type PeopleListener = {
  hear(identity: string, audio: HeardAudio): void;
  gone(identity: string): void;
  close(): void;
};

export function listenToPeople(
  deps: {
    transcriber: SpeechTranscriber;
    logger: Logger;
    now: () => number;
    /** #1219: the names the people are likely to say (the call's agents), read when a session opens. */
    vocabulary?: () => readonly string[];
  },
  onTurn: (turn: HeardTurn) => void,
  /** #1217: a person began to speak (60 ms of speech on their track): an agent speaking then is cut. */
  onSpeechStart: (identity: string) => void = () => undefined,
): PeopleListener {
  const people = new Map<string, Person>();
  /** Where each person's turn under way began, in ms of their own audio. */
  const turnStart = new Map<string, number>();
  /** #1219: each person's turns whose text has not come yet, by their order. */
  const transcribing = new Map<string, Set<number>>();
  /** Part of every key: a bridge started again does not take its turns for the ones it sent before. */
  const startedAt = deps.now();
  /**
   * The turns this listener heard, of everyone: it numbers each key, and outlives a person's session (their track
   * coming back, their transcription lost), so a later turn is never taken for one already written.
   */
  let turns = 0;
  let closed = false;
  /**
   * #1267: each person's failures in a row (lost or not opened), with the last one's reason; a turn transcribed sets it
   * back to none.
   */
  const failures = new Map<string, { attempt: number; reason: string }>();
  /** #1267: the failures and the reopenings of this listener by reason, which each log of one carries. */
  const lossesBy = new Map<string, number>();
  const reopensBy = new Map<string, number>();
  /** #1267: the reason the listening stopped for good, once a permanent error came. */
  let stopped: string | null = null;

  function reasonOf(error: unknown): string {
    if (!(error instanceof SpeechTranscriberError)) return "UNKNOWN";
    return error.code ?? (error.status === null ? "UNKNOWN" : `STATUS_${error.status}`);
  }

  /** #1267: a person's session lost or not opened: they wait, longer each time, or the listening stops for good. */
  function failed(identity: string, message: string, error: unknown) {
    const reason = reasonOf(error);
    const count = (lossesBy.get(reason) ?? 0) + 1;
    lossesBy.set(reason, count);
    const attempt = (failures.get(identity)?.attempt ?? 0) + 1;
    failures.set(identity, { attempt, reason });
    const permanent = PERMANENT_CODES.has(reason);
    const retryInMs = permanent ? null : Math.min(RETRY_FIRST_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
    const fields = error === null || error === undefined ? {} : errorFields(error);
    deps.logger.warn(message, { ...fields, reason, count, attempt, retryInMs });
    if (permanent && stopped === null) {
      stopped = reason;
      deps.logger.error("call listening stopped", { reason, count });
    }
    people.set(identity, {
      kind: "failed",
      until: retryInMs === null ? Number.POSITIVE_INFINITY : deps.now() + retryInMs,
    });
  }

  async function open(identity: string, state: Extract<Person, { kind: "opening" }>) {
    let session: TranscriptionSession;
    try {
      session = await deps.transcriber.open({ vocabulary: deps.vocabulary?.() ?? [] });
    } catch (error) {
      if (!closed && people.get(identity) === state) failed(identity, "call listening not opened", error);
      return;
    }
    if (closed || people.get(identity) !== state) {
      session.close();
      return;
    }
    const live: Extract<Person, { kind: "live" }> = {
      kind: "live",
      session,
      vad: new VoiceActivity({ sampleRate: state.waiting[0]?.sampleRate ?? 24_000, silenceMs: TURN_SILENCE_MS }),
      lastAt: deps.now(),
    };
    people.set(identity, live);
    for (const audio of state.waiting) feed(identity, live, audio);
  }

  function feed(identity: string, live: Extract<Person, { kind: "live" }>, audio: HeardAudio) {
    live.lastAt = deps.now();
    for (const event of live.vad.push(audio.pcm)) {
      if (event.kind === "end") {
        turns += 1;
        void commit(identity, live, {
          n: turns,
          durationMs: event.atMs - (turnStart.get(identity) ?? event.atMs),
        });
        turnStart.delete(identity);
        continue;
      }
      if (event.kind === "start") {
        onSpeechStart(identity);
        // The turn's audio began with the onset carried before it, by the audio's own clock.
        turnStart.set(identity, event.atMs - Math.round((event.pcm.length / 2 / audio.sampleRate) * 1000));
      }
      live.session.append(event.pcm, audio.sampleRate);
    }
  }
  async function commit(
    identity: string,
    live: Extract<Person, { kind: "live" }>,
    turn: { n: number; durationMs: number },
  ) {
    const committedAt = deps.now();
    const pending = transcribing.get(identity) ?? new Set<number>();
    transcribing.set(identity, pending);
    pending.add(turn.n);
    let text: string;
    try {
      text = await live.session.commit();
    } catch (error) {
      deps.logger.warn("call turn not transcribed", errorFields(error));
      return;
    } finally {
      pending.delete(turn.n);
    }
    // #1267: the session heard a turn through: a later loss is waited on from the start again.
    failures.delete(identity);
    if (text === "" || closed) return;
    onTurn({
      identity,
      key: `${identity}:${startedAt}:${turn.n}`,
      text,
      durationMs: Math.max(0, turn.durationMs),
      // The VAD ends a turn after its silence: the speech itself ended that much before.
      speechEndedAt: committedAt - TURN_SILENCE_MS,
      committedAt,
      transcribedAt: deps.now(),
      order: turn.n,
      // Saying the next turn, or a later turn already said and its text still to come; never an earlier one, whose
      // text may come after this one's (the transcription answers each turn on its own).
      continues: turnStart.has(identity) || [...pending].some((n) => n > turn.n),
    });
  }

  function sweep(now: number) {
    for (const [identity, state] of people) {
      if (state.kind === "live" && now - state.lastAt > IDLE_MS) {
        state.session.close();
        people.delete(identity);
      }
    }
  }

  function forget(identity: string) {
    const state = people.get(identity);
    if (state?.kind === "live") state.session.close();
    people.delete(identity);
    turnStart.delete(identity);
    failures.delete(identity);
  }

  return {
    hear(identity, audio) {
      if (closed || stopped !== null) return;
      const now = deps.now();
      // A session lost while the person still speaks (the transcriber's connection closed): a new one hears them,
      // after the wait of #1267.
      const current = people.get(identity);
      if (current?.kind === "live" && !current.session.isOpen()) {
        current.session.close();
        turnStart.delete(identity);
        // #1219: with the vendor's code, so a wrong key or model on a deploy reads in the log, not only that it was lost.
        failed(identity, "call listening lost", current.session.failure());
        if (stopped !== null) return;
      }
      const state = people.get(identity);
      if (state === undefined || (state.kind === "failed" && now >= state.until)) {
        sweep(now);
        const failure = failures.get(identity);
        if (failure !== undefined) {
          const count = (reopensBy.get(failure.reason) ?? 0) + 1;
          reopensBy.set(failure.reason, count);
          deps.logger.info("call listening reopened", { reason: failure.reason, count, attempt: failure.attempt });
        }
        const opening: Person = { kind: "opening", waiting: [audio] };
        people.set(identity, opening);
        void open(identity, opening);
        return;
      }
      if (state.kind === "failed") return;
      if (state.kind === "opening") {
        state.waiting.push(audio);
        let bytes = state.waiting.reduce((sum, one) => sum + one.pcm.length, 0);
        while (bytes > MAX_WAITING_BYTES && state.waiting.length > 1) bytes -= state.waiting.shift()?.pcm.length ?? 0;
        return;
      }
      feed(identity, state, audio);
    },
    gone: forget,
    close() {
      closed = true;
      for (const identity of [...people.keys()]) forget(identity);
    },
  };
}
