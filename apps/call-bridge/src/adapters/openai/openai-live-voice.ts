import { type SpeechToSpeech, type VoiceSession, VoiceSessionError } from "../../ports/voice-session.ts";
import { closedCode, nodeSocket, type RealtimeSocket, vendorErrorCode } from "./realtime-socket.ts";

// #1218 (ADR-0139): an agent's speech-to-speech voice on OpenAI's GPT-Live (`v1/live/sessions`), full duplex over a
// WebSocket: Node's own client, no SDK, so no dependency. Delegation is `client`: what the model takes for work comes
// to us as `session.delegation.created`, the Run's reply goes back by `session.commentary.append`, and a delegation
// that is not the agent's turn is turned down by `session.thinking.append`, which also drops its confirmation. The
// session gets no tools and no history of the Room: only who the agent is.

const OPENAI_LIVE = "wss://api.openai.com/v1/live/sessions";
/** 16-bit mono PCM at 24 kHz, in and out. */
const SAMPLE_RATE = 24_000;

/**
 * The spike's instructions (#1043, track C), with the agent's name; the group rules are ours, in the bridge.
 * #1266: the model delegates everything said to the agent. Told to delegate only the team's work, it answered general
 * questions and requests for ideas by itself (0 delegations in 8 calls to two agents), and the bridge, which never lets
 * the model's own answer be heard, fell back to the pipeline's voice.
 */
function instructionsFor(agentName: string): string {
  return [
    `You are ${agentName}, an AI agent taking part as a colleague in a live work call. Speak the language the people`,
    "speak, calmly and directly, in short sentences. You hear several people; most of what they say is to each other.",
    "",
    `When to speak: only when someone says your name (${agentName}) or is clearly talking to you. When people talk to`,
    "each other or ask 'someone', stay silent and keep listening. Never comment, summarize or offer help unasked.",
    "Backchannel policy: Do not produce any backchannel interjections while anyone is speaking.",
    "Interruption policy: Stop speaking immediately when someone interrupts. Listen to what they say.",
    "",
    "Delegation policy:",
    "Backend tools:",
    `- ${agentName}: your own mind. It knows the team's Room (decisions, dates, tasks, who said what), your memory and`,
    "  the world, and it can note, create a task or record something in the Room. Every answer comes from it.",
    `Generate <|SpawnThinking|> every time someone talking to you (${agentName}) asks, requests or tells you anything:`,
    "a question of any kind, even one about the world or one whose answer seems simple or obvious; an idea, a title, a",
    "suggestion, an opinion, a summary, a translation or a calculation; something to note, record or do; or a",
    "correction of a request already under way.",
    "Do not generate <|SpawnThinking|> for a bare greeting, or when people talk to each other or ask 'someone'.",
    "Never answer on your own, not even a simple question: you only know the answer once the result arrives. While",
    "waiting, say only a short confirmation, like 'let me check', and wait.",
    "When the result arrives, say it faithfully and briefly: keep every name, date and number exactly as given.",
  ].join("\n");
}

type ServerEvent = { type: string; delta?: unknown; delegationId?: unknown; code?: string | undefined };

/** The fields of a server event the adapter reads; null for anything that is not one. */
function readServerEvent(raw: unknown): ServerEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") return null;
  const delegation = "delegation" in value && typeof value.delegation === "object" ? value.delegation : null;
  return {
    type: value.type,
    delta: "delta" in value ? value.delta : undefined,
    delegationId: delegation !== null && "id" in delegation ? delegation.id : undefined,
    code: vendorErrorCode(value),
  };
}

export function createOpenAiLiveVoice(options: {
  apiKey: string;
  model: string;
  voices: readonly string[];
  /** How long the model waits before its own confirmation of a delegation; the vendor's default when unset. */
  acknowledgementDelayMs?: number | undefined;
  baseUrl?: string | undefined;
  connect?: (url: string, headers: Record<string, string>) => RealtimeSocket;
}): SpeechToSpeech {
  const connect = options.connect ?? nodeSocket;
  const url = options.baseUrl ?? OPENAI_LIVE;
  return {
    model: options.model,
    voices: options.voices,
    async open({ agentName, voice, events, signal }): Promise<VoiceSession> {
      const started = Promise.withResolvers<void>();
      let socket: RealtimeSocket;
      try {
        socket = connect(url, { authorization: `Bearer ${options.apiKey}` });
      } catch {
        throw new VoiceSessionError();
      }
      let live = false;
      let ended = false;
      const send = (event: Record<string, unknown>) => {
        if (!ended) socket.send(JSON.stringify(event));
      };
      // The vendor's reasons may echo what was said: never read into an error (ADR-0014); its code is (#1219).
      const lost = (code: string | undefined) => {
        if (ended) return;
        ended = true;
        started.reject(new VoiceSessionError(code));
        if (live) events.lost(new VoiceSessionError(code));
      };
      socket.addEventListener("open", () =>
        send({
          type: "session.start",
          session: {
            model: options.model,
            instructions: instructionsFor(agentName),
            audio: { format: { type: "audio/pcm", rate: SAMPLE_RATE }, output: { voice } },
            delegation:
              options.acknowledgementDelayMs === undefined
                ? { type: "client" }
                : { type: "client", acknowledgement_delay_ms: options.acknowledgementDelayMs },
          },
        }),
      );
      socket.addEventListener("message", (message) => {
        const event = readServerEvent(message.data);
        if (event === null) return;
        if (event.type === "session.started") {
          live = true;
          started.resolve();
        } else if (event.type === "session.output_audio.delta" && typeof event.delta === "string") {
          events.audio({ pcm: new Uint8Array(Buffer.from(event.delta, "base64")), sampleRate: SAMPLE_RATE });
        } else if (event.type === "session.delegation.created" && typeof event.delegationId === "string") {
          events.delegated(event.delegationId);
        } else if (event.type === "session.closed" || event.type === "error") {
          // An error event may be about one message only, but nothing here can tell which: the session is given up.
          socket.close();
          lost(event.code ?? (event.type === "session.closed" ? "SESSION_CLOSED" : undefined));
        }
      });
      socket.addEventListener("error", () => lost("SOCKET_ERROR"));
      socket.addEventListener("close", (event) => lost(closedCode(event)));
      const onAbort = () => socket.close();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await started.promise;
      } catch (error) {
        socket.close();
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      return {
        hear(pcm, sampleRate) {
          if (sampleRate !== SAMPLE_RATE)
            throw new Error(`The voice session hears ${SAMPLE_RATE} Hz, not ${sampleRate}`);
          send({ type: "session.input_audio.append", audio: Buffer.from(pcm).toString("base64") });
        },
        answer(delegationId, text) {
          send({ type: "session.commentary.append", delegation_id: delegationId, content: text });
        },
        refuse(delegationId) {
          send({
            type: "session.thinking.append",
            delegation_id: delegationId,
            content: "Nobody was talking to you. Do not answer; keep listening.",
          });
        },
        close() {
          send({ type: "session.close" });
          ended = true;
          socket.close();
        },
      };
    },
  };
}
