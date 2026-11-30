import {
  isPermanentFailure,
  type SpeechTranscriber,
  SpeechTranscriberError,
  type TranscriptionSession,
} from "../../ports/speech-transcriber.ts";
import { closedCode, nodeSocket, type RealtimeSocket, vendorErrorCode } from "./realtime-socket.ts";

// #1043 (listening): a participant's speech to text on OpenAI's realtime transcription (gpt-live-transcribe), over a
// WebSocket: no SDK, so no dependency. The model has no turn detection of its own (no server or semantic VAD): the
// caller appends the audio while the person talks and commits when their turn ends (our VAD), and the text of the
// committed item comes ~0.5 s later. It takes PCM at 24 kHz only, as the bridge reads the media server's tracks; any
// other rate is resampled here.

const OPENAI_TRANSCRIPTION = "wss://api.openai.com/v1/realtime?intent=transcription";
/** #1267: asked with the session's key when its handshake fails, to tell a refused key from a dropped line. */
const OPENAI_MODELS = "https://api.openai.com/v1/models";
const PROBE_TIMEOUT_MS = 5_000;
const RATE = 24_000;

/**
 * Linear resampling of 16-bit mono PCM to 24 kHz, one stream: the position of the next sample carries over from chunk
 * to chunk, so a stream of chunks resamples as one.
 */
class Resampler {
  private position = 0;
  private readonly from: number;

  constructor(from: number) {
    this.from = from;
  }

  push(pcm: Uint8Array): Uint8Array {
    if (this.from === RATE) return pcm;
    const input = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const samples = Math.floor(pcm.byteLength / 2);
    const step = this.from / RATE;
    const out: number[] = [];
    while (this.position < samples) {
      const index = Math.floor(this.position);
      const fraction = this.position - index;
      const a = input.getInt16(index * 2, true);
      const b = index + 1 < samples ? input.getInt16((index + 1) * 2, true) : a;
      out.push(Math.round(a + (b - a) * fraction));
      this.position += step;
    }
    this.position -= samples;
    const bytes = new Uint8Array(out.length * 2);
    const view = new DataView(bytes.buffer);
    for (const [i, value] of out.entries()) view.setInt16(i * 2, value, true);
    return bytes;
  }
}

type ServerEvent = { type: string; itemId?: string; transcript?: string; code?: string };

function readServerEvent(raw: unknown): ServerEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") return null;
  const itemId = "item_id" in value && typeof value.item_id === "string" ? value.item_id : undefined;
  const transcript = "transcript" in value && typeof value.transcript === "string" ? value.transcript : undefined;
  const code = vendorErrorCode(value);
  return {
    type: value.type,
    ...(code === undefined ? {} : { code }),
    ...(itemId === undefined ? {} : { itemId }),
    ...(transcript === undefined ? {} : { transcript }),
  };
}

export function createOpenAiLiveTranscriber(options: {
  apiKey: string;
  model: string;
  /** The languages the meeting is spoken in, as ISO 639-1 codes. */
  languages: string[];
  /** Latency against accuracy: `minimal` gives text earliest. */
  delay?: "minimal" | "low" | "medium" | "high" | "xhigh";
  connect?: (url: string, headers: Record<string, string>) => RealtimeSocket;
  probe?: typeof fetch;
}): SpeechTranscriber {
  const connect = options.connect ?? nodeSocket;
  const probe = options.probe ?? fetch;

  /**
   * #1267: a handshake that failed. Node's WebSocket hides the HTTP status of a refused upgrade (an error, then a close
   * 1006), so a wrong key reads as a dropped line and is tried again forever. The API, asked with the same key, says
   * whether it refuses it: 401 is a permanent failure, with the vendor's code when it is a known one. Anything else
   * keeps the socket's error, 403 too: a key may be barred from listing models and still transcribe (OpenAI restricts
   * a key's permissions per endpoint).
   */
  async function explain(error: unknown): Promise<unknown> {
    if (!(error instanceof SpeechTranscriberError) || !error.code?.startsWith("SOCKET_")) return error;
    try {
      const response = await probe(OPENAI_MODELS, {
        headers: { authorization: `Bearer ${options.apiKey}` },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (response.status !== 401) return error;
      const body: unknown = await response.json().catch(() => null);
      const code = typeof body === "object" && body !== null ? vendorErrorCode(body) : undefined;
      return new SpeechTranscriberError(
        response.status,
        code !== undefined && isPermanentFailure(code) ? code : "AUTHENTICATION_ERROR",
      );
    } catch {
      return error;
    }
  }

  return {
    model: options.model,
    async open({ signal, vocabulary = [] }): Promise<TranscriptionSession> {
      const opened = Promise.withResolvers<void>();
      const socket = (() => {
        try {
          return connect(OPENAI_TRANSCRIPTION, { authorization: `Bearer ${options.apiKey}` });
        } catch {
          throw new SpeechTranscriberError(null);
        }
      })();
      /** Commits sent and not yet acknowledged, in order; then each turn by its item. */
      const committing: Array<PromiseWithResolvers<string>> = [];
      const turns = new Map<string, PromiseWithResolvers<string>>();
      let lost = false;
      /** #1219: what the session was lost with; the last error event's code says why the vendor closed it. */
      let failure: SpeechTranscriberError | null = null;
      let lastCode: string | undefined;
      const failAll = (error: SpeechTranscriberError) => {
        if (!lost) failure = error;
        lost = true;
        for (const turn of [...committing.splice(0), ...turns.values()]) turn.reject(error);
        turns.clear();
      };
      socket.addEventListener("open", () => opened.resolve());
      socket.addEventListener("message", (event) => {
        const parsed = readServerEvent(event.data);
        if (parsed === null) return;
        lastCode = parsed.code ?? lastCode;
        switch (parsed.type) {
          case "input_audio_buffer.committed": {
            const turn = committing.shift();
            if (turn !== undefined && parsed.itemId !== undefined) turns.set(parsed.itemId, turn);
            return;
          }
          case "conversation.item.input_audio_transcription.completed": {
            const turn = parsed.itemId === undefined ? undefined : turns.get(parsed.itemId);
            if (turn === undefined || parsed.itemId === undefined) return;
            turns.delete(parsed.itemId);
            turn.resolve((parsed.transcript ?? "").trim());
            return;
          }
          case "conversation.item.input_audio_transcription.failed": {
            const turn = parsed.itemId === undefined ? undefined : turns.get(parsed.itemId);
            if (turn === undefined || parsed.itemId === undefined) return;
            turns.delete(parsed.itemId);
            // The vendor's message may quote the speech: never read into the error (ADR-0014); its code is.
            turn.reject(new SpeechTranscriberError(null, parsed.code));
            return;
          }
          case "error": {
            const error = new SpeechTranscriberError(null, parsed.code);
            // #1267: a key or a model refused may come with the socket still open, and no commit to fail: the
            // session is lost with it, so the listener stops instead of feeding a session that hears nothing.
            if (isPermanentFailure(parsed.code)) {
              failAll(error);
              socket.close();
              return;
            }
            // An error of a commit (an empty buffer) comes before its `committed`: it fails the oldest commit.
            committing.shift()?.reject(error);
            return;
          }
          default:
            return;
        }
      });
      const lose = (code: string) => {
        const error = new SpeechTranscriberError(null, lastCode ?? code);
        failAll(error);
        opened.reject(error);
      };
      socket.addEventListener("error", () => lose("SOCKET_ERROR"));
      socket.addEventListener("close", (event) => lose(closedCode(event)));
      const onAbort = () => socket.close();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await opened.promise;
      } catch (error) {
        socket.close();
        throw await explain(error);
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      // #1394: gpt-live-transcribe rejects the whole session when a keyword holds `<`, `>` or a line break.
      const keywords = vocabulary.filter((name) => name.length > 0 && !/[<>\r\n]/.test(name));
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: { type: "audio/pcm", rate: RATE },
                transcription: {
                  model: options.model,
                  delay: options.delay ?? "minimal",
                  languages: options.languages,
                  // #1219: the names as the model's prompt; measured on pt-BR, it then hears "Atlas" every time.
                  ...(vocabulary.length === 0 ? {} : { prompt: vocabulary.join(", ") }),
                  // #1394: `prompt` is free-form setting, so a short name opening a line is still heard as an ordinary
                  // word ("Caio" as "Hi", "Bia" as "Ia"). `keywords` are the literal terms this model boosts.
                  ...(keywords.length === 0 ? {} : { keywords }),
                },
                // gpt-live-transcribe has no server or semantic VAD: the caller commits each turn.
                turn_detection: null,
              },
            },
          },
        }),
      );
      const resamplers = new Map<number, Resampler>();
      return {
        append(pcm, sampleRate) {
          if (lost) return;
          let resampler = resamplers.get(sampleRate);
          if (resampler === undefined) {
            resampler = new Resampler(sampleRate);
            resamplers.set(sampleRate, resampler);
          }
          const audio = Buffer.from(resampler.push(pcm)).toString("base64");
          socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
        },
        commit() {
          if (lost) return Promise.reject(new SpeechTranscriberError(null));
          const turn = Promise.withResolvers<string>();
          committing.push(turn);
          socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
          return turn.promise;
        },
        close() {
          lost = true;
          socket.close();
        },
        isOpen: () => !lost,
        failure: () => failure,
      };
    },
  };
}
