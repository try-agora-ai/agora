import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type { ParticipantAudio } from "../../ports/meeting-bot.ts";
import type { SpeechTranscriber, TranscriptionSession } from "../../ports/speech-transcriber.ts";
import { clearCallListeningDown, markCallListeningDown } from "./call-audio-socket.ts";
import { listCallAgents } from "./calls.repo.ts";
import { isAgentVoiceInCall, participantName, receiveMeetingBotEvent } from "./receive-bot-event.ts";
import { VoiceActivity } from "./voice-activity.ts";

// #1043 (listening): the call heard from each participant's own audio, on the listening bot's socket, instead of
// Meet's captions (~5 s late). Per participant: our VAD finds where a turn ends (600 ms of silence), the audio of the
// turn goes to a transcription session while they talk, and the commit's text (~0.5 s later) is written as a line of
// the call by the participant's name, through `receiveMeetingBotEvent` as a caption was. The agents' own voices are
// not transcribed. Nothing of the audio or the text goes to the logs (ADR-0014).

type ListenDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "runLauncher">;
type Line = { callId: string; workspaceId: string; seq: number };

/** How long a participant's audio waits while their session opens; past it, the oldest is dropped. */
const MAX_WAITING_BYTES = 16_000 * 2 * 5;
/** A participant silent this long has their session closed; their next word opens another. */
const IDLE_MS = 5 * 60_000;
/** A participant whose session was lost, or could not open, is tried again after 1 s, then 2, 4… up to 30 s. */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const retryAfter = (failures: number) => Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1));
/**
 * The silence that ends a turn. Measured on pt-BR speech (#1043, 2026-11-14): 400 ms split a sentence at a comma's pause into
 * two lines, so the agent would hear half a question; 600 ms kept every sentence whole, for ~150 ms more.
 */
const TURN_SILENCE_MS = 600;
/** Who speaks without a name the meeting showed. */
const UNKNOWN_SPEAKER = "Someone";

type Participant =
  | { kind: "opening"; waiting: ParticipantAudio[]; lastAt: number; failures: number }
  | { kind: "ignored"; until: number | null; failures: number }
  | {
      kind: "live";
      session: TranscriptionSession;
      sampleRate: number;
      vad: VoiceActivity;
      turnStartedAt: number | null;
      lastAt: number;
      failures: number;
    };

export type CallListener = { hear(audio: ParticipantAudio): void; close(): void };

export function listenToCall(
  deps: ListenDeps,
  call: { workspaceId: string; callId: string; callAgentId: string; botRef: string },
  transcriber: SpeechTranscriber,
  onLine: (line: Line) => void,
): CallListener {
  const scope = { workspaceId: call.workspaceId };
  const ids = { callId: toPublicId("call", call.callId) };
  const participants = new Map<string, Participant>();
  /** The participants whose transcription is down: while any is, the captions are the transcript (review, P2). */
  const down = new Set<string>();
  let closed = false;

  function fail(ref: string, failures: number) {
    participants.set(ref, { kind: "ignored", until: deps.clock.now().getTime() + retryAfter(failures), failures });
    down.add(ref);
    markCallListeningDown(deps, call.callAgentId).catch((error: unknown) => {
      deps.logger.warn("call listening down not marked", { ...ids, ...errorFields(error) });
    });
  }

  function recovered(ref: string) {
    if (!down.delete(ref) || down.size > 0) return;
    clearCallListeningDown(deps, call.callAgentId).catch((error: unknown) => {
      deps.logger.warn("call listening down not cleared", { ...ids, ...errorFields(error) });
    });
  }

  /** The provider dropped a participant's session: it is closed, and their next turn opens another after a wait. */
  function lost(ref: string, session: TranscriptionSession) {
    const state = participants.get(ref);
    if (closed || state?.kind !== "live" || state.session !== session) return;
    session.close();
    deps.logger.warn("call listening lost", { ...ids, failures: state.failures + 1 });
    fail(ref, state.failures + 1);
  }

  /** Only the bot whose lines are written transcribes, and never an agent's voice. */
  async function shouldTranscribe(ref: string): Promise<boolean> {
    const agents = await listCallAgents(deps.db, scope, call.callId);
    const listener = agents.find((one) => one.state === "in_call") ?? agents.find((one) => one.state === "joining");
    if (listener?.id !== call.callAgentId) return false;
    const name = await participantName(deps, call.callId, ref);
    return name === null || !(await isAgentVoiceInCall(deps, scope, call.callId, name));
  }

  async function open(ref: string, state: Extract<Participant, { kind: "opening" }>) {
    let session: TranscriptionSession | null = null;
    const sampleRate = state.waiting[0]?.sampleRate ?? 16_000;
    let vad: VoiceActivity;
    try {
      // A rate the VAD cannot frame ignores this participant (the adapter already drops the rates it does not send).
      vad = new VoiceActivity({ sampleRate, silenceMs: TURN_SILENCE_MS });
      if (!(await shouldTranscribe(ref))) {
        participants.set(ref, { kind: "ignored", until: null, failures: 0 });
        return;
      }
      const opened: { session: TranscriptionSession | null } = { session: null };
      session = await transcriber.open({
        onLost: () => {
          if (opened.session !== null) lost(ref, opened.session);
        },
      });
      opened.session = session;
    } catch (error) {
      deps.logger.warn("call listening not opened", { ...ids, ...errorFields(error) });
      fail(ref, state.failures + 1);
      return;
    }
    if (closed) {
      session.close();
      return;
    }
    const live: Participant = {
      kind: "live",
      session,
      sampleRate,
      vad,
      turnStartedAt: null,
      lastAt: state.lastAt,
      failures: state.failures,
    };
    participants.set(ref, live);
    recovered(ref);
    for (const audio of state.waiting) feed(ref, live, audio);
  }

  function feed(ref: string, live: Extract<Participant, { kind: "live" }>, audio: ParticipantAudio) {
    // The VAD frames one rate: a frame at another is dropped.
    if (audio.sampleRate !== live.sampleRate) return;
    live.lastAt = deps.clock.now().getTime();
    for (const event of live.vad.push(audio.pcm)) {
      if (event.kind === "start") {
        live.turnStartedAt = audio.at - Math.round((event.pcm.length / 2 / audio.sampleRate) * 1000);
        live.session.append(event.pcm, audio.sampleRate);
      } else if (event.kind === "audio") {
        live.session.append(event.pcm, audio.sampleRate);
      } else {
        const startedAt = live.turnStartedAt ?? audio.at;
        live.turnStartedAt = null;
        void commit(ref, live.session, { startedAt, endedAt: audio.at });
      }
    }
  }

  async function commit(ref: string, session: TranscriptionSession, turn: { startedAt: number; endedAt: number }) {
    const committedAt = deps.clock.now().getTime();
    let text: string;
    try {
      text = await session.commit();
    } catch (error) {
      deps.logger.warn("call turn not transcribed", { ...ids, ...errorFields(error) });
      return;
    }
    const transcribedAt = deps.clock.now().getTime();
    const state = participants.get(ref);
    // A turn heard: a later loss waits from the start again.
    if (state?.kind === "live" && state.session === session) state.failures = 0;
    if (text === "" || closed) return;
    try {
      const name = (await participantName(deps, call.callId, ref)) ?? UNKNOWN_SPEAKER;
      const line = await receiveMeetingBotEvent(deps, {
        kind: "utterance",
        source: "audio",
        botRef: call.botRef,
        key: `audio:${ref}:${turn.startedAt}`,
        speaker: { name, ref },
        text,
        startedAt: turn.startedAt,
        durationMs: Math.max(0, turn.endedAt - turn.startedAt),
      });
      // Listening latency: from the end of the turn (by the meeting's clock) to its text, and the commit's own share.
      deps.logger.info("call line transcribed", {
        ...ids,
        ...(line === null ? {} : { seq: line.seq }),
        speechEndedAt: new Date(turn.endedAt).toISOString(),
        transcribedAt: new Date(transcribedAt).toISOString(),
        commitToTextMs: transcribedAt - committedAt,
        endToTextMs: transcribedAt - turn.endedAt,
        model: transcriber.model,
      });
      if (line !== null) onLine(line);
    } catch (error) {
      deps.logger.warn("call transcribed line not written", { ...ids, ...errorFields(error) });
    }
  }

  function sweep(now: number) {
    for (const [ref, state] of participants) {
      if (state.kind === "live" && now - state.lastAt > IDLE_MS) {
        state.session.close();
        participants.delete(ref);
      }
    }
  }

  return {
    hear(audio) {
      if (closed) return;
      const now = deps.clock.now().getTime();
      const state = participants.get(audio.participantRef);
      if (state === undefined || (state.kind === "ignored" && state.until !== null && now >= state.until)) {
        sweep(now);
        const failures = state?.kind === "ignored" ? state.failures : 0;
        const opening: Participant = { kind: "opening", waiting: [audio], lastAt: now, failures };
        participants.set(audio.participantRef, opening);
        void open(audio.participantRef, opening);
        return;
      }
      if (state.kind === "ignored") return;
      if (state.kind === "opening") {
        state.waiting.push(audio);
        let bytes = state.waiting.reduce((sum, one) => sum + one.pcm.length, 0);
        while (bytes > MAX_WAITING_BYTES && state.waiting.length > 1) bytes -= state.waiting.shift()?.pcm.length ?? 0;
        return;
      }
      feed(audio.participantRef, state, audio);
    },
    close() {
      closed = true;
      for (const state of participants.values()) if (state.kind === "live") state.session.close();
      participants.clear();
    },
  };
}
