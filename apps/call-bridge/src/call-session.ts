import { type BridgeJoinResponse, fromPublicId } from "@agora/contracts";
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
 * #1216 (ADR-0140): the bridge in one call. Each agent of the call enters its room as a participant of its own, with
 * the token the API gave and its own name; the first one in listens to every person, and each turn a person speaks is
 * written to the Room as theirs. An agent that could not enter is tried again on `retry`, with the others staying in.
 * The session ends when the call's room closes, when one of its agents is taken out (the bridge comes back in with all
 * of them a little later), or on `stop`, when the call ended.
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

  const listener = listenToPeople(deps, (turn) => void write(turn));
  const connections: MediaConnection[] = [];
  /** The agents of the call that are not in it: the ones that could not enter. */
  const missing = new Set<string>();
  const anyClosed = Promise.withResolvers<void>();
  /** The retry under way, which the session's end waits for before it leaves. */
  let retrying: Promise<void> | null = null;
  /** Set once the session is leaving: an agent that gets in after it is taken out at once. */
  let ending = false;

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
                  wants: isPerson,
                  audio: (identity, audio) => listener.hear(identity, audio),
                  gone: (identity, reason) => {
                    // Ids only: a track that broke is told apart from a person who left.
                    if (reason === "broken") deps.logger.warn("call track not read", { ...ids, participant: identity });
                    listener.gone(identity);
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
    try {
      await enter(joined, joined.agents);
      if (connections.length === 0) return;
      await Promise.race([stopped.promise, anyClosed.promise]);
    } finally {
      ending = true;
      listener.close();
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
    .finally(() => deps.logger.info("call session ended", ids));
  return { done, retry, stop: () => stopped.resolve() };
}
