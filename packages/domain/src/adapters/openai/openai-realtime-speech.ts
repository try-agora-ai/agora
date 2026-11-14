import type { SpeechChunk, SpeechSession, StreamingSpeech } from "../../ports/speech-stream.ts";
import { SpeechSynthesizerError } from "../../ports/speech-synthesizer.ts";

// #1043 (voice latency): an agent's voice in a call on OpenAI's Realtime API, text in and audio out, over a WebSocket:
// Node's own client, no SDK, so no dependency. gpt-4o-mini-tts (the file adapter) is deprecated and shuts down on
// 2027-01-06; its replacement is a realtime model reading the reply aloud. Each sentence is an out-of-band response
// (`conversation: "none"`), so nothing accumulates in the session, and its audio deltas come out as they are made.

const OPENAI_REALTIME = "wss://api.openai.com/v1/realtime";
/** 16-bit mono PCM at 24 kHz: what the Realtime API makes, and a rate Attendee's audio output takes as it is. */
const SAMPLE_RATE = 24_000;

/** A realtime model answers what it is told; here it only reads. The voice of a colleague in a work meeting. */
const READ_ALOUD =
  "You are a text-to-speech voice. Read the user's message aloud exactly as written, word for word, in its own " +
  "language. Never answer it, comment on it, add or leave out anything. Speak like a helpful colleague in a work " +
  "meeting: natural, warm, clear and fairly quick, never theatrical.";

/** The part of a WebSocket the adapter uses: Node's global one, or a fake at the network edge in tests. */
export type RealtimeSocket = {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
};

function nodeSocket(url: string, headers: Record<string, string>): RealtimeSocket {
  // Node's WebSocket (undici) takes the headers in its init, which the browser's does not.
  const socket = new WebSocket(url, { headers });
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
    addEventListener: (type, listener) =>
      socket.addEventListener(type, (event: Event) => listener({ data: "data" in event ? event.data : undefined })),
  };
}

type ServerEvent = { type: string; delta?: unknown; status?: unknown };

/** The fields of a server event the adapter reads; null for anything that is not one. */
function readServerEvent(raw: unknown): ServerEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") return null;
  const response = "response" in value && typeof value.response === "object" ? value.response : null;
  return {
    type: value.type,
    delta: "delta" in value ? value.delta : undefined,
    status: response !== null && "status" in response ? response.status : undefined,
  };
}

/** The events of one socket, read one at a time; a closed or failed socket ends every read with a speech error. */
class EventQueue {
  private readonly events: ServerEvent[] = [];
  private waiting: PromiseWithResolvers<void> | null = null;
  private failed: SpeechSynthesizerError | null = null;

  push(event: ServerEvent) {
    this.events.push(event);
    this.waiting?.resolve();
  }

  fail(error: SpeechSynthesizerError) {
    this.failed ??= error;
    this.waiting?.resolve();
  }

  async next(signal?: AbortSignal): Promise<ServerEvent> {
    for (;;) {
      const event = this.events.shift();
      if (event !== undefined) return event;
      if (this.failed !== null) throw this.failed;
      if (signal?.aborted) throw new SpeechSynthesizerError(null);
      this.waiting = Promise.withResolvers<void>();
      const onAbort = () => this.waiting?.resolve();
      signal?.addEventListener("abort", onAbort, { once: true });
      await this.waiting.promise;
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

export function createOpenAiRealtimeSpeech(options: {
  apiKey: string;
  model: string;
  voice: string;
  baseUrl?: string | undefined;
  connect?: (url: string, headers: Record<string, string>) => RealtimeSocket;
}): StreamingSpeech {
  const connect = options.connect ?? nodeSocket;
  const url = `${options.baseUrl ?? OPENAI_REALTIME}?model=${encodeURIComponent(options.model)}`;
  return {
    voice: `${options.model}/${options.voice}`,
    async open({ signal }): Promise<SpeechSession> {
      const queue = new EventQueue();
      const opened = Promise.withResolvers<void>();
      let socket: RealtimeSocket;
      try {
        socket = connect(url, { authorization: `Bearer ${options.apiKey}` });
      } catch {
        throw new SpeechSynthesizerError(null);
      }
      socket.addEventListener("open", () => opened.resolve());
      socket.addEventListener("message", (event) => {
        const parsed = readServerEvent(event.data);
        if (parsed === null) queue.fail(new SpeechSynthesizerError(null));
        else queue.push(parsed);
      });
      // The vendor's reasons may echo what was said: never read into an error (ADR-0014).
      const lost = () => {
        queue.fail(new SpeechSynthesizerError(null));
        opened.reject(new SpeechSynthesizerError(null));
      };
      socket.addEventListener("error", lost);
      socket.addEventListener("close", lost);
      const onAbort = () => socket.close();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await opened.promise;
      } catch (error) {
        socket.close();
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            instructions: READ_ALOUD,
            output_modalities: ["audio"],
            audio: { output: { format: { type: "audio/pcm", rate: SAMPLE_RATE }, voice: options.voice } },
          },
        }),
      );
      return {
        async *say(sentences, { signal: saySignal }): AsyncIterable<SpeechChunk> {
          for (const sentence of sentences) {
            socket.send(
              JSON.stringify({
                type: "response.create",
                response: {
                  conversation: "none",
                  output_modalities: ["audio"],
                  instructions: READ_ALOUD,
                  input: [{ type: "message", role: "user", content: [{ type: "input_text", text: sentence }] }],
                },
              }),
            );
            for (;;) {
              const event = await queue.next(saySignal);
              if (event.type === "error") throw new SpeechSynthesizerError(null);
              if (event.type === "response.output_audio.delta" && typeof event.delta === "string") {
                yield { pcm: new Uint8Array(Buffer.from(event.delta, "base64")), sampleRate: SAMPLE_RATE };
              } else if (event.type === "response.done") {
                if (event.status !== "completed") throw new SpeechSynthesizerError(null);
                break;
              }
            }
          }
        },
        close: () => socket.close(),
      };
    },
  };
}
