import { setTimeout as sleep } from "node:timers/promises";
import { type BridgeJoinResponse, type BridgeUtteranceBody, fromPublicId } from "@agora/contracts";
import { errorFields, type Logger } from "@agora/domain/logger";
import { MEETING_TOPIC, meetingSpeakers } from "./listening/meeting-speakers.ts";
import { type HeardTurn, listenToPeople } from "./listening/people-listener.ts";
import { mixPeople } from "./listening/people-mix.ts";
import type { CallMeter } from "./metering/call-meter.ts";
import type { AgoraApi } from "./ports/agora-api.ts";
import type { MediaConnection, MediaRoom } from "./ports/media-room.ts";
import type { StreamingSpeech } from "./ports/speech-stream.ts";
import type { SpeechTranscriber } from "./ports/speech-transcriber.ts";
import type { SpeechToSpeech } from "./ports/voice-session.ts";
import { createCallFloor, type Speaker } from "./speaking/call-floor.ts";
import { createVoiceFront } from "./speaking/voice-front.ts";

export type BridgeDeps = {
  api: AgoraApi;
  media: MediaRoom;
  transcriber: SpeechTranscriber;
  /** #1217: the agents' voice. */
  speech: StreamingSpeech;
  /**
   * #1218 (ADR-0139): the agents' speech-to-speech voice, when it is on (`CALL_VOICE_SESSION`); off, every reply is said
   * by `speech`, the pipeline.
   */
  voice?: SpeechToSpeech | null;
  /** #1218: whether the room hears the voice session's own confirmation (`CALL_VOICE_SESSION_ACKNOWLEDGE`). */
  acknowledge?: boolean;
  logger: Logger;
  now: () => number;
  /** #1339 (ADR-0155): where the call's usage is counted, by the minute; the bridge reports it. */
  meter?: CallMeter;
};

export type CallSession = {
  /** Resolves when the bridge is out of the call, for whatever reason; never rejects. */
  readonly done: Promise<void>;
  /** Tries again to bring in the agents that could not enter, with fresh tokens; the ones in stay. */
  retry(): void;
  stop(): void;
};

/**
 * ADR-0140: only the people's tracks are heard. An agent's track (`agent_…`) is never taken: an agent follows another
 * by the text of the Room's log, and an agent's voice never calls another agent (ADR-0117).
 */
const isPerson = (identity: string) => fromPublicId("user", identity) !== undefined;

/**
 * #1255 (ADR-0144): an external meeting's gateway, `meeting_<call>`: its one track is everyone in the meeting, and it
 * tells on the data channel who speaks there. It is no agent, so it is heard like a person.
 */
const isMeeting = (identity: string) => identity.startsWith("meeting_");

/** #1217: an agent's voice, by its place among the call's agents: two agents of a call never sound alike. */
function voiceOf(voices: readonly string[], joined: BridgeJoinResponse, agentId: string): string {
  const place = Math.max(
    0,
    joined.agents.findIndex((one) => one.agentId === agentId),
  );
  return voices[place % voices.length] ?? "";
}

/** #1218: the rate of the people's audio and of the speech-to-speech voice. */
const LIVE_RATE = 24_000;

/** #1217: how long before a turn the API failed to take is sent again (the same key: it is written once). */
const WRITE_RETRY_MS = 1_000;

/** #1217: a wait for the next reply that failed (the API restarting) is tried again after this. */
const SPEECH_RETRY_MS = 1_000;

/**
 * #1219: a line that is only an agent's name waits this long, from its text, for the same person to speak again; if
 * they do not, it was a name said alone. The name's text comes ~1.2 s after it was said, so this is ~2.7 s of pause.
 */
const NAME_ONLY_WAIT_MS = 1_500;
/**
 * #1219: once the person speaks again after the name, it waits for that turn, up to this. Measured on pt-BR speech:
 * "Atlas, … o que a Iris acabou de dizer?" ended 3.1 s after the name, and its text came 1.1 s later.
 */
const NAME_ONLY_HOLD_MS = 15_000;

/** A name as a person would say it, without case, accents or punctuation. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Two turns of one person as one: the first's text and start, the second's end and times. */
function joinTurns(first: HeardTurn, next: HeardTurn): HeardTurn {
  const startedAt = first.speechEndedAt - first.durationMs;
  return { ...next, key: first.key, text: `${first.text} ${next.text}`, durationMs: next.speechEndedAt - startedAt };
}

/**
 * #1216 (ADR-0140): the bridge in one call. Each agent of the call enters its room as a participant of its own, with
 * the token the API gave and its own name; the first one in listens to every person, and each turn a person speaks is
 * written to the Room as theirs. An agent that could not enter is tried again on `retry`, with the others staying in.
 * The session ends when the call's room closes, when one of its agents is taken out (the bridge comes back in with all
 * of them a little later), or on `stop`, when the call ended.
 */
export function startCallSession(deps: BridgeDeps, callId: string): CallSession {
  const stopped = Promise.withResolvers<void>();
  const ids = { callId };

  /** #1255: who speaks in the call's external meeting, by the name it shows, from its gateway's messages. */
  const meeting = meetingSpeakers();
  /** #1255: the meeting's turns put a name to, and the ones that could not be: counts only, never a name. */
  const named = { named: 0, unnamed: 0 };

  /**
   * Who said `turn`: the person of its track or (#1255) for the meeting's track, the name shown for who was speaking
   * there while it lasted, or none on a doubt. The turn's audio began `durationMs` before the VAD closed it.
   */
  function speakerOf(turn: HeardTurn): BridgeUtteranceBody["speaker"] {
    if (!isMeeting(turn.identity)) return turn.identity;
    const name = meeting.nameOf({ startedAt: turn.committedAt - turn.durationMs, endedAt: turn.speechEndedAt });
    named[name === null ? "unnamed" : "named"] += 1;
    return { name };
  }

  /** #1217: a turn the API failed to take is sent once more: the call's workflow hears it only through the API. */
  async function post(turn: HeardTurn) {
    const body = { speaker: speakerOf(turn), key: turn.key, text: turn.text, durationMs: turn.durationMs };
    try {
      return await deps.api.postUtterance(callId, body);
    } catch {
      await sleep(WRITE_RETRY_MS);
      return deps.api.postUtterance(callId, body);
    }
  }

  async function write(turn: HeardTurn) {
    try {
      const seq = await post(turn);
      const writtenAt = deps.now();
      if (seq !== null) {
        floor.heard(seq, turn.speechEndedAt);
        // #1218: only a line written to the Room, by a member, may give an agent's voice session the floor.
        front?.line(seq, turn.text, turn.speechEndedAt);
      }
      // Listening latency, hop by hop, never the text: from the end of the speech to its text, and to its line.
      deps.logger.info("call turn written", {
        ...ids,
        written: seq !== null,
        ...(seq === null ? {} : { seq }),
        speechEndedAt: new Date(turn.speechEndedAt).toISOString(),
        endToTextMs: turn.transcribedAt - turn.speechEndedAt,
        commitToTextMs: turn.transcribedAt - turn.committedAt,
        textToWrittenMs: writtenAt - turn.transcribedAt,
        model: deps.transcriber.model,
      });
    } catch (error) {
      deps.logger.warn("call turn not written", { ...ids, ...errorFields(error) });
    }
  }

  const front =
    deps.voice === undefined || deps.voice === null
      ? null
      : createVoiceFront({
          voice: deps.voice,
          logger: deps.logger,
          now: deps.now,
          ids,
          floorBusy: () => floor.busy(),
          acknowledge: deps.acknowledge === true,
          session: (agentId, open) =>
            open
              ? deps.meter?.start("call_session", agentId, deps.now())
              : deps.meter?.stop("call_session", agentId, deps.now()),
        });
  const floor = createCallFloor({
    ...deps,
    ids,
    front: () => front,
    metered: (agentId, ms) => deps.meter?.add("call_voice", agentId, ms, deps.now()),
  });
  /** #1218: the people, mixed, for the voice sessions; never an agent's track (ADR-0117). */
  const mix = front === null ? null : mixPeople((pcm) => front.hear(pcm, LIVE_RATE));
  /** #1219: the names of the call's agents, for each person's transcription. */
  const names = new Set<string>();
  /** #1219: a person's line that is only an agent's name, waiting for their next one; by identity. */
  const held = new Map<string, { turn: HeardTurn; timer: ReturnType<typeof setTimeout> }>();

  function release(identity: string, afterMs: number) {
    const entry = held.get(identity);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      held.delete(identity);
      void write(entry.turn);
    }, afterMs);
  }

  /**
   * #1219: a turn heard. A person who pauses after an agent's name would otherwise be written as two lines, and the
   * gate would give the agent the bare name and leave the question unanswered: the name waits for their next turn.
   */
  function heard(turn: HeardTurn) {
    const before = held.get(turn.identity);
    // An earlier turn whose text came late is its own line, and the name goes on waiting for what follows it.
    if (before !== undefined && turn.order < before.turn.order) {
      void write(turn);
      return;
    }
    if (before !== undefined) {
      clearTimeout(before.timer);
      held.delete(turn.identity);
      void write(joinTurns(before.turn, turn));
      return;
    }
    const said = plain(turn.text);
    if ([...names].some((name) => plain(name) === said)) {
      held.set(turn.identity, { turn, timer: setTimeout(() => undefined, 0) });
      // Already saying the next turn (the name's text comes ~1.2 s after it): wait for that turn.
      release(turn.identity, turn.continues ? NAME_ONLY_HOLD_MS : NAME_ONLY_WAIT_MS);
      return;
    }
    void write(turn);
  }
  const listener = listenToPeople(
    {
      ...deps,
      vocabulary: () => [...names],
      // #1339: a person's track is billed as theirs; an external meeting's one track, as the call's.
      metered: (identity, ms) =>
        deps.meter?.add("call_transcription", isMeeting(identity) ? callId : identity, ms, deps.now()),
    },
    heard,
    (identity) => {
      // #1219: a name waiting for this person's next turn keeps waiting while they say it.
      release(identity, NAME_ONLY_HOLD_MS);
      floor.cut(identity);
      front?.cut();
    },
  );
  const connections: MediaConnection[] = [];
  /** #1217: each agent's track and voice in the room, by `agent_…`. */
  const speakers = new Map<string, Speaker>();
  const leaving = new AbortController();
  /** The agents of the call that are not in it: the ones that could not enter. */
  const missing = new Set<string>();
  const anyClosed = Promise.withResolvers<void>();
  /** The retry under way, which the session's end waits for before it leaves. */
  let retrying: Promise<void> | null = null;
  /** Set once the session is leaving: an agent that gets in after it is taken out at once. */
  let ending = false;
  /** #1217: the runs whose reply this session said (or tried to). */
  const said = new Set<string>();
  /** #1217: the loop that says the call's replies, which the session's end waits for. */
  let speaking: Promise<void> | null = null;

  /**
   * #1217: the call's replies, one at a time: each is asked of the API as soon as the one before ended, said by its
   * agent under the call's floor, and its end told back, so the call's workflow takes its next turn.
   */
  async function speak() {
    while (!ending) {
      let speech: Awaited<ReturnType<AgoraApi["nextSpeech"]>>;
      try {
        speech = await deps.api.nextSpeech(callId, { signal: leaving.signal });
      } catch (error) {
        if (ending) return;
        deps.logger.warn("call speech not read", { ...ids, ...errorFields(error) });
        await sleep(SPEECH_RETRY_MS, undefined, { signal: leaving.signal }).catch(() => undefined);
        continue;
      }
      if (speech === null) continue;
      // A run's reply is said once, should the API hand it twice (a step retried after it was handed).
      const outcome = said.has(speech.runId)
        ? "spoken"
        : await floor.say(speech, speakers.get(speech.agentId), deps.now());
      said.add(speech.runId);
      try {
        await deps.api.speechEnded(callId, speech.runId, { outcome });
      } catch (error) {
        // The workflow stops waiting on its own a little later.
        deps.logger.warn("call speech end not told", { ...ids, runId: speech.runId, ...errorFields(error) });
      }
    }
  }

  /** Brings each agent of `agents` in; the first one in listens. */
  async function enter(joined: BridgeJoinResponse, agents: BridgeJoinResponse["agents"]) {
    for (const entering of agents) {
      const listens = connections.length === 0;
      try {
        const connection = await deps.media.join({
          url: joined.url,
          token: entering.token,
          ...(listens
            ? {
                hearing: {
                  wants: (identity) => isPerson(identity) || isMeeting(identity),
                  data: (identity, topic, payload) => {
                    if (isMeeting(identity) && topic === MEETING_TOPIC) meeting.message(payload, deps.now());
                  },
                  audio: (identity, audio) => {
                    listener.hear(identity, audio);
                    if (audio.sampleRate === LIVE_RATE) mix?.push(identity, audio.pcm);
                  },
                  gone: (identity, reason) => {
                    // Ids only: a track that broke is told apart from a person who left.
                    if (reason === "broken") deps.logger.warn("call track not read", { ...ids, participant: identity });
                    listener.gone(identity);
                    mix?.gone(identity);
                  },
                },
              }
            : {}),
        });
        if (ending) {
          // In after the session ended (a retried join that was slow): out again, never left alone in the room.
          await connection.leave();
          continue;
        }
        connections.push(connection);
        speakers.set(entering.agentId, {
          track: connection.voice,
          voice: voiceOf(deps.speech.voices, joined, entering.agentId),
        });
        front?.join({
          agentId: entering.agentId,
          name: entering.name,
          voice: voiceOf(deps.voice?.voices ?? [], joined, entering.agentId),
          track: connection.voice,
        });
        missing.delete(entering.agentId);
        void connection.closed.then(() => anyClosed.resolve());
        deps.logger.info("call agent joined", { ...ids, agentId: entering.agentId, listens });
      } catch (error) {
        missing.add(entering.agentId);
        deps.logger.warn("call agent not joined", { ...ids, agentId: entering.agentId, ...errorFields(error) });
      }
    }
  }

  async function run() {
    const joined = await deps.api.joinCall(callId);
    if (joined === null) return;
    for (const agent of joined.agents) names.add(agent.name);
    try {
      await enter(joined, joined.agents);
      if (connections.length === 0) return;
      speaking = speak();
      await Promise.race([stopped.promise, anyClosed.promise]);
    } finally {
      ending = true;
      leaving.abort();
      // A name still waiting is written as it was said: the call is ending, nothing will follow it.
      for (const { turn, timer } of held.values()) {
        clearTimeout(timer);
        void write(turn);
      }
      held.clear();
      floor.cut("bridge");
      await speaking;
      listener.close();
      front?.close();
      await retrying;
      await Promise.all(
        connections.map((one) =>
          one
            .leave()
            .catch((error: unknown) => deps.logger.warn("call agent not left", { ...ids, ...errorFields(error) })),
        ),
      );
    }
  }

  async function retryMissing() {
    try {
      const joined = await deps.api.joinCall(callId);
      if (joined !== null && !ending) {
        await enter(
          joined,
          joined.agents.filter((agent) => missing.has(agent.agentId)),
        );
      }
    } catch (error) {
      deps.logger.warn("call agents not retried", { ...ids, ...errorFields(error) });
    }
  }

  function retry() {
    if (ending || retrying !== null || missing.size === 0 || connections.length === 0) return;
    retrying = retryMissing().finally(() => {
      retrying = null;
    });
  }

  const done = run()
    .catch((error: unknown) => deps.logger.warn("call session failed", { ...ids, ...errorFields(error) }))
    // #1255: how many of an external meeting's turns had a name, by count only.
    .finally(() => deps.logger.info("call session ended", { ...ids, ...named }));
  return { done, retry, stop: () => stopped.resolve() };
}
