import { resolve } from "node:path";
import { parseArgs } from "node:util";

const options = {
  help: { type: "boolean", short: "h" },
  name: { type: "string" },
  profile: { type: "string" },
  guest: { type: "boolean" },
  participants: { type: "string" },
  "show-browser": { type: "boolean" },
  context: { type: "string" },
  transcribe: { type: "boolean" },
  "text-brain": { type: "boolean" },
  "direct-voice": { type: "boolean" },
};

function parseMeetUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Use o link direto de uma sala do Google Meet.");
  }
  if (
    url.origin !== "https://meet.google.com" ||
    url.username ||
    url.password ||
    !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)
  ) {
    throw new Error("Use o link direto de uma sala do Google Meet.");
  }
  return url.origin + url.pathname.replace(/\/$/, "");
}

export function readOptions(args, env = process.env) {
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  const [command, link] = positionals;
  if (values.help || !command) return { command: "help" };
  const profileDir = resolve(
    values.profile || (command === "join" && values.guest ? ".local/chrome-guest" : ".local/chrome"),
  );
  if (command === "profile" && positionals.length === 1) return { command, profileDir };
  if (command !== "join" || positionals.length !== 2) {
    throw new Error("Use profile ou join <link>. Veja --help.");
  }

  const meetUrl = parseMeetUrl(link);
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("Configure OPENAI_API_KEY no .env antes de entrar na chamada.");
  const name = (values.name ?? "Agora Lab (IA)").trim();
  if (!name || name.length > 60) throw new Error("Use um nome de participante de 1 a 60 caracteres.");
  const participants = values.participants ?? "1";
  if (!["1", "2"].includes(participants)) throw new Error("Use --participants 1 ou --participants 2.");
  if (values["text-brain"] && values["direct-voice"]) throw new Error("Escolha entre --text-brain e --direct-voice.");
  // Spike #1229: on the server, speech and transcripts never reach the logs.
  const server = env.AGORA_SPIKE_SERVER === "1";
  const transcribe = values.transcribe === true || env.AGORA_TRANSCRIBE === "1";
  if (server && transcribe) throw new Error("--transcribe is not allowed on the server (AGORA_SPIKE_SERVER=1).");
  const textBrain = !values["direct-voice"];
  const textEffort = env.OPENAI_TEXT_REASONING_EFFORT?.trim() || undefined;
  if (textBrain && textEffort && !["none", "low"].includes(textEffort)) {
    throw new Error("Use none ou low em OPENAI_TEXT_REASONING_EFFORT.");
  }

  return {
    command,
    meetUrl,
    profileDir,
    apiKey,
    name,
    showBrowser: values["show-browser"] === true,
    server,
    browserExecutable: env.AGORA_BROWSER_EXECUTABLE?.trim() || undefined,
    // Fallback measured by the spike only: a host without user namespaces cannot give Chrome its sandbox.
    noSandbox: server && env.AGORA_CHROME_NO_SANDBOX === "1",
    shotsDir: env.AGORA_SPIKE_SHOTS?.trim() || undefined,
    identity: values.guest ? "guest" : "account",
    expectedParticipants: Number(participants),
    contextPath: values.context ? resolve(values.context) : null,
    model: env.OPENAI_REALTIME_MODEL?.trim() || (textBrain ? "gpt-realtime-2.1-mini" : "gpt-realtime-2.1"),
    voice: env.OPENAI_REALTIME_VOICE?.trim() || "marin",
    transcribe,
    textBrain,
    textModel: env.OPENAI_TEXT_MODEL?.trim() || "gpt-6-luna",
    textEffort,
    language: "pt",
    vadSilence: 450,
  };
}
