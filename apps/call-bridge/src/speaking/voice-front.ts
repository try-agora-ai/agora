import { callsByName } from "@agora/domain/addressing";
import { errorFields, type Logger } from "@agora/domain/logger";
import { type CallVoiceDelegationOutcome, recordCallReplyHop, recordCallVoiceDelegation } from "@agora/telemetry";
import { rms } from "../listening/voice-activity.ts";
import type { AgentVoice } from "../ports/media-room.ts";
import type { SpeechChunk } from "../ports/speech-stream.ts";
import { type SpeechToSpeech, type VoiceSession, VoiceSessionError } from "../ports/voice-session.ts";

/** How long a delegation waits for the person's line that may call its agent before it is turned down. */
const DECIDE_MS = 2_000;
/** A line older than this, by the bridge's clock, does not give an agent the floor for a delegation. */
const LINE_WINDOW_MS = 6_000;
/** The most the agent's confirmation sounds: past it the model is quiet until the Run's reply, said or not. */
const ACKNOWLEDGEMENT_MS = 3_000;
/** An accepted delegation with no reply of its Run after this is dropped: the call's workflow did not pick the agent. */
const ANSWER_WAIT_MS = 60_000;
/** The Run's reply has been said once the model's voice is quiet this long after its first sound. */
const QUIET_MS = 900;
/**
 * #1264: RMS, on the 16-bit scale, at or under which the model's audio is silence (about -72 dBFS, inaudible). The
 * vendor's session is full duplex and streams its output without pause, its silence included, and says nothing when a
 * reply ends: only audio above this tells that the model is still talking. Kept this low so a quiet stretch of the
 * reply itself is never taken for its end.
 */
const SILENCE_RMS = 8;
/** A reply with no sound after this is given up: a voice that hangs does not hold the floor. */
const FIRST_AUDIO_MS = 10_000;
/** A session lost or not opened is tried again after this. */
const REOPEN_MS = 30_000;

type Output =
  | { kind: "muted" }
  | { kind: "acknowledging"; line: Line }
  | { kind: "replying"; push(chunk: SpeechChunk): void };

type Agent = {
  agentId: string;
  name: string;
  voice: string;
  track: AgentVoice;
  session: VoiceSession | null;
  opening: boolean;
  reopenAt: number;
  output: Output;
  /** Delegations waiting for our gate, by id, with the time each came in. */
  pending: Map<string, number>;
  /** The delegation our gate accepted, waiting for the Run's reply. */
  accepted: { id: string; at: number; line: Line } | null;
  /** The confirmation's audio, played in order on the agent's track. */
  playing: Promise<void>;
  /** Told when the session is lost, to a reply being said through it. */
  lost?: () => void;
};

type Line = { seq: number; text: string; at: number; speechEndedAt: number; claimedBy: string | null };

export type VoiceFront = {
  readonly model: string;
  /** An agent of the call entered the room: its session opens. */
  join(agent: { agentId: string; name: string; voice: string; track: AgentVoice }): void;
  /** The people's audio, mixed: every agent's session hears it. */
  hear(pcm: Uint8Array, sampleRate: number): void;
  /** A person's line was written to the Room: the gate's evidence of whom they called. */
  line(seq: number, text: string, speechEndedAt: number): void;
  /** A person began to speak, or a reply is about to be said: every confirmation stops at once. */
  cut(): void;
  /**
   * The Run's reply for `agentId`, said by its voice session through the delegation our gate accepted: the audio as it
   * is made. Null when the agent has none, and the reply is said by the pipeline's voice.
   */
  reply(agentId: string, text: string, signal: AbortSignal): AsyncIterable<SpeechChunk> | null;
  close(): void;
};

/**
 * #1218 (ADR-0139): the speech-to-speech voices of one call. Each agent has a voice session that hears only the
 * people, mixed, and talks for it: confirms in about a second and says the Run's reply naturally. The model never does
 * the work nor decides who speaks:
 * - a delegation is accepted only when a person's latest line calls exactly that agent by name (ADR-0117), so with two
 *   agents only one has the floor; any other is turned down, and its confirmation never sounds;
 * - the work is the Run's, picked by the call's workflow as always: its reply, already in the Room's log, is what the
 *   session says, through the accepted delegation;
 * - the model's own voice is heard only as the short confirmation of an accepted delegation and as the Run's reply.
 * Nothing of what is said or heard goes to the logs: ids, outcomes and times only (ADR-0014).
 */
export function createVoiceFront(deps: {
  voice: SpeechToSpeech;
  logger: Logger;
  now: () => number;
  ids: { callId: string };
  /** Whether the call's floor is saying a reply: a confirmation never sounds over it. */
  floorBusy: () => boolean;
  /**
   * Whether the model's own short confirmation of an accepted delegation is heard. Off, the room hears only the Run's
   * reply, which is in the Room's log; on waits for the founder's decision (ADR-0139).
   */
  acknowledge: boolean;
  /** #1339 (ADR-0155): an agent's session opened or ended, for the call's usage: billed by the minute it is open. */
  session?: (agentId: string, open: boolean) => void;
}): VoiceFront {
  const agents = new Map<string, Agent>();
  const lines: Line[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let closed = false;

  const later = (ms: number, act: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) act();
    }, ms);
    timers.add(timer);
  };

  function count(agent: Agent, outcome: CallVoiceDelegationOutcome) {
    recordCallVoiceDelegation(outcome);
    deps.logger.info("call voice delegation", { ...deps.ids, agentId: agent.agentId, outcome });
  }

  function refuse(agent: Agent, id: string) {
    agent.pending.delete(id);
    agent.session?.refuse(id);
    count(agent, "refused");
  }

  /** The latest line within the window, if it calls `agent` and only it, and no other agent took it. */
  function lineFor(agent: Agent): Line | null {
    const now = deps.now();
    const latest = lines.at(-1);
    if (latest === undefined || now - latest.at > LINE_WINDOW_MS) return null;
    if (latest.claimedBy !== null && latest.claimedBy !== agent.agentId) return null;
    const called = [...agents.values()].filter((one) => callsByName(latest.text, one.name));
    return called.length === 1 && called[0] === agent ? latest : null;
  }

  function decide(agent: Agent, id: string, final: boolean) {
    if (!agent.pending.has(id)) return;
    const line = lineFor(agent);
    if (line === null) {
      if (final) refuse(agent, id);
      return;
    }
    agent.pending.delete(id);
    // A newer delegation of the same agent replaces the one before: the model asked again.
    if (agent.accepted !== null) agent.session?.refuse(agent.accepted.id);
    line.claimedBy = agent.agentId;
    agent.accepted = { id, at: deps.now(), line };
    count(agent, "accepted");
    if (deps.acknowledge && !deps.floorBusy()) {
      // One voice at a time: a confirmation under way, of another agent, stops for this one.
      for (const other of agents.values()) {
        if (other !== agent && other.output.kind === "acknowledging") {
          other.output = { kind: "muted" };
          other.track.cut();
        }
      }
      const acknowledging: Output = { kind: "acknowledging", line };
      agent.output = acknowledging;
      later(ACKNOWLEDGEMENT_MS, () => {
        if (agent.output === acknowledging) agent.output = { kind: "muted" };
      });
    }
    later(ANSWER_WAIT_MS, () => {
      if (agent.accepted?.id !== id) return;
      agent.accepted = null;
      agent.session?.refuse(id);
      if (agent.output.kind === "acknowledging") agent.output = { kind: "muted" };
      count(agent, "expired");
    });
  }

  function onAudio(agent: Agent, chunk: SpeechChunk) {
    const output = agent.output;
    if (output.kind === "replying") {
      output.push(chunk);
      return;
    }
    if (output.kind === "muted") return;
    const now = deps.now();
    if (deps.floorBusy()) {
      agent.output = { kind: "muted" };
      return;
    }
    if (output.line.speechEndedAt > 0) {
      recordCallReplyHop("speech_to_acknowledgement", now - output.line.speechEndedAt);
      deps.logger.info("call voice acknowledged", {
        ...deps.ids,
        agentId: agent.agentId,
        speechToAcknowledgementMs: now - output.line.speechEndedAt,
      });
      output.line.speechEndedAt = 0;
    }
    agent.playing = agent.playing
      .then(() => (agent.output === output ? agent.track.play(chunk.pcm, chunk.sampleRate) : undefined))
      .catch(() => undefined);
  }

  function open(agent: Agent) {
    if (closed || agent.opening || agent.session !== null || deps.now() < agent.reopenAt) return;
    agent.opening = true;
    deps.voice
      .open({
        agentName: agent.name,
        voice: agent.voice,
        events: {
          delegated(id) {
            agent.pending.set(id, deps.now());
            decide(agent, id, false);
            later(DECIDE_MS, () => decide(agent, id, true));
          },
          audio: (chunk) => onAudio(agent, chunk),
          lost(error) {
            if (agent.session !== null) deps.session?.(agent.agentId, false);
            agent.session = null;
            agent.lost?.();
            agent.accepted = null;
            agent.pending.clear();
            agent.reopenAt = deps.now() + REOPEN_MS;
            // #1219: with the vendor's code; live, the sessions were lost after most turns and nothing said why.
            deps.logger.warn("call voice session lost", { ...deps.ids, agentId: agent.agentId, ...errorFields(error) });
          },
        },
      })
      .then(
        (session) => {
          if (closed) session.close();
          else {
            agent.session = session;
            deps.session?.(agent.agentId, true);
          }
        },
        (error: unknown) => {
          agent.reopenAt = deps.now() + REOPEN_MS;
          deps.logger.warn("call voice session not opened", {
            ...deps.ids,
            agentId: agent.agentId,
            ...errorFields(error),
          });
        },
      )
      .finally(() => {
        agent.opening = false;
      });
  }

  async function* say(agent: Agent, accepted: NonNullable<Agent["accepted"]>, text: string, signal: AbortSignal) {
    const chunks: SpeechChunk[] = [];
    /** Silence after the voice, held until the voice comes back. */
    const pause: SpeechChunk[] = [];
    let wake = Promise.withResolvers<void>();
    /** Set once the model was quiet `QUIET_MS` after its first sound: the reply was said. */
    let said = false;
    let silent = false;
    let gone = false;
    let sounded = false;
    agent.lost = () => {
      gone = true;
      wake.resolve();
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const firstAudio = setTimeout(() => {
      silent = true;
      wake.resolve();
    }, FIRST_AUDIO_MS);
    const output: Output = {
      kind: "replying",
      push(chunk) {
        // #1264: silence is not the reply going on. Before the first sound it is dropped (the first sound is the
        // reply's start); after it, it is held, and played only if the voice comes back (a pause between sentences),
        // so the silence the session keeps streaming once the reply was said neither sounds nor holds the floor.
        if (rms(chunk.pcm) <= SILENCE_RMS) {
          if (sounded) pause.push(chunk);
          return;
        }
        clearTimeout(firstAudio);
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          said = true;
          wake.resolve();
        }, QUIET_MS);
        sounded = true;
        chunks.push(...pause.splice(0), chunk);
        wake.resolve();
      },
    };
    agent.output = output;
    agent.accepted = null;
    agent.session?.answer(accepted.id, text);
    count(agent, "answered");
    const onAbort = () => wake.resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        const chunk = chunks.shift();
        if (chunk !== undefined) {
          yield chunk;
          continue;
        }
        if (signal.aborted || said) return;
        // Lost or mute before its first sound: the floor has the pipeline say the reply instead.
        if (gone || agent.session === null) {
          if (sounded) return;
          throw new VoiceSessionError();
        }
        if (silent) throw new VoiceSessionError();
        wake = Promise.withResolvers<void>();
        await wake.promise;
      }
    } finally {
      clearTimeout(firstAudio);
      clearTimeout(quiet);
      delete agent.lost;
      signal.removeEventListener("abort", onAbort);
      if (agent.output === output) agent.output = { kind: "muted" };
    }
  }

  return {
    model: deps.voice.model,
    join({ agentId, name, voice, track }) {
      if (agents.has(agentId)) return;
      const agent: Agent = {
        agentId,
        name,
        voice,
        track,
        session: null,
        opening: false,
        reopenAt: 0,
        output: { kind: "muted" },
        pending: new Map(),
        accepted: null,
        playing: Promise.resolve(),
      };
      agents.set(agentId, agent);
      open(agent);
    },
    hear(pcm, sampleRate) {
      for (const agent of agents.values()) {
        if (agent.session === null) open(agent);
        else agent.session.hear(pcm, sampleRate);
      }
    },
    line(seq, text, speechEndedAt) {
      lines.push({ seq, text, at: deps.now(), speechEndedAt, claimedBy: null });
      if (lines.length > 20) lines.shift();
      for (const agent of agents.values()) for (const id of [...agent.pending.keys()]) decide(agent, id, false);
    },
    cut() {
      for (const agent of agents.values()) {
        if (agent.output.kind !== "acknowledging") continue;
        agent.output = { kind: "muted" };
        agent.track.cut();
      }
    },
    reply(agentId, text, signal) {
      const agent = agents.get(agentId);
      const accepted = agent?.accepted ?? null;
      if (agent === undefined || accepted === null || agent.session === null) return null;
      return say(agent, accepted, text, signal);
    },
    close() {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const agent of agents.values()) {
        if (agent.session !== null) deps.session?.(agent.agentId, false);
        agent.session?.close();
        agent.session = null;
      }
    },
  };
}
