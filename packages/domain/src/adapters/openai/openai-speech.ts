import { type SpeechSynthesizer, SpeechSynthesizerError } from "../../ports/speech-synthesizer.ts";

// #1043: an agent's voice in a call, on OpenAI's text-to-speech over HTTP: no SDK, so no dependency.

const OPENAI = "https://api.openai.com/v1";

/** How an agent speaks in a call: a colleague in a meeting, brief and natural. */
const VOICE_INSTRUCTIONS =
  "Speak like a helpful colleague in a work meeting: natural, warm, clear and fairly quick, never theatrical. " +
  "Speak in the language of the text.";

export function createOpenAiSpeechSynthesizer(options: {
  apiKey: string;
  baseUrl?: string | undefined;
  model: string;
  voice: string;
}): SpeechSynthesizer {
  const url = `${options.baseUrl ?? OPENAI}/audio/speech`;
  return {
    voice: `${options.model}/${options.voice}`,
    async synthesize(text, { signal }) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: options.model,
            voice: options.voice,
            input: text,
            instructions: VOICE_INSTRUCTIONS,
            response_format: "mp3",
          }),
          ...(signal === undefined ? {} : { signal }),
        });
      } catch {
        throw new SpeechSynthesizerError(null);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new SpeechSynthesizerError(response.status);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
