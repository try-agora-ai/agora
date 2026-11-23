import { fromPublicId } from "@agora/contracts";
import { errorFields, type Logger } from "@agora/domain/logger";
import { type HeardTurn, listenToPeople } from "./listening/people-listener.ts";
import type { AgoraApi } from "./ports/agora-api.ts";
import type { MediaConnection, MediaRoom } from "./ports/media-room.ts";
import type { SpeechTranscriber } from "./ports/speech-transcriber.ts";

export type BridgeDeps = {
  api: AgoraApi;
  media: MediaRoom;
  transcriber: SpeechTranscriber;
  logger: Logger;
  now: () => number;
};

export type CallSession = {
  /** Resolves when the bridge is out of the call, for whatever reason; never rejects. */
  readonly done: Promise<void>;
  stop(): void;
};

/**
 * ADR-0140: only the people's tracks are heard. An agent's track (`agent_…`) is never taken: an agent follows another
 * by the text of the Room's log, and an agent's voice never calls another agent (ADR-0117).
 */
const isPerson = (identity: string) => fromPublicId("user", identity) !== undefined;

/**
 * #1216 (ADR-0140): the bridge in one call. Each agent of the call enters its room as a participant of its own, with
 * the token the API gave and its own name; the first one in listens to every person, and each turn a person speaks is
 * written to the Room as theirs. The session ends when the call's room closes, when one of its participants is taken
 * out (the bridge comes back in with all of them on its next look), or on `stop`, when the call ended.
 */
export function startCallSession(deps: BridgeDeps, callId: string): CallSession {
  const stopped = Promise.withResolvers<void>();
  const ids = { callId };

  async function write(turn: HeardTurn) {
    try {
      const seq = await deps.api.postUtterance(callId, {
        speaker: turn.identity,
        key: turn.key,
        text: turn.text,
        durationMs: turn.durationMs,
      });
      const writtenAt = deps.now();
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

  async function run() {
    const joined = await deps.api.joinCall(callId);
    if (joined === null) return;
    const listener = listenToPeople(deps, (turn) => void write(turn));
    const connections: MediaConnection[] = [];
    try {
      for (const agent of joined.agents) {
        const listens = connections.length === 0;
        try {
          const connection = await deps.media.join({
            url: joined.url,
            token: agent.token,
            ...(listens
              ? {
                  hearing: {
                    wants: isPerson,
                    audio: (identity, audio) => listener.hear(identity, audio),
                    gone: (identity) => listener.gone(identity),
                  },
                }
              : {}),
          });
          connections.push(connection);
          deps.logger.info("call agent joined", { ...ids, agentId: agent.agentId, listens });
        } catch (error) {
          deps.logger.warn("call agent not joined", { ...ids, agentId: agent.agentId, ...errorFields(error) });
        }
      }
      if (connections.length === 0) return;
      await Promise.race([stopped.promise, ...connections.map((one) => one.closed)]);
    } finally {
      listener.close();
      await Promise.all(
        connections.map((one) =>
          one
            .leave()
            .catch((error: unknown) => deps.logger.warn("call agent not left", { ...ids, ...errorFields(error) })),
        ),
      );
    }
  }

  const done = run()
    .catch((error: unknown) => deps.logger.warn("call session failed", { ...ids, ...errorFields(error) }))
    .finally(() => deps.logger.info("call session ended", ids));
  return { done, stop: () => stopped.resolve() };
}
