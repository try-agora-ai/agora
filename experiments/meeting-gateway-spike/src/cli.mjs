import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { runAgent } from "./agent.mjs";
import { readOptions } from "./config.mjs";
import { prepareProfile } from "./meet.mjs";
import { sampleResources, usageCounters } from "./spike-metrics.mjs";

// The repo lint bans console; these write the same lines.
const print = (line) => process.stdout.write(`${line}\n`);
const printError = (line) => process.stderr.write(`${line}\n`);

// Spike #1229: one JSON line per measurement, for scripts/summarize.mjs. Numbers, states and ids only.
function metric(data) {
  print(`metric ${JSON.stringify({ at: new Date().toISOString(), ...data })}`);
}

let serverMode = false;

const usage = `Agora Meet Voice

  npm start -- profile [--profile pasta]
  npm start -- join "https://meet.google.com/abc-defg-hij" [opções]

  --name "Agora Lab (IA)"  Nome usado pelo agente e pelo perfil convidado
  --profile pasta         Perfil Chromium dedicado
  --context arquivo       Arquivo de texto com contexto inicial da reunião
  --transcribe            Exibe a transcrição OpenAI no terminal
  --direct-voice          Usa voz direta pela Realtime para comparação
  --guest                 Usa o fluxo de convidado, sujeito à admissão do Meet
  --participants 2        Espera duas pessoas além do bot para um teste em grupo
  --show-browser          Mostra a janela do agente para depuração
  -h, --help              Mostra este guia

  Padrão de voz e raciocínio: Responses API, busca na web e Realtime Mini.
`;

function report(event) {
  switch (event.type) {
    case "usage":
      metric({ type: "usage", source: event.source, model: event.model, usage: usageCounters(event.usage) });
      return;
    case "audible-latency":
    case "transport":
    case "resources":
      metric(event);
      return;
  }
  if (
    ["meet", "participants", "response", "acknowledgement", "text-answer", "interruption", "web-search"].includes(
      event.type,
    )
  ) {
    metric({
      type: event.type,
      ...(event.state ? { state: event.state } : {}),
      ...(event.ms !== undefined ? { ms: event.ms } : {}),
      ...(event.count !== undefined ? { count: event.count } : {}),
    });
  }
  switch (event.type) {
    case "meet":
      print(`Meet · ${event.state}`);
      break;
    case "voice-ready":
      print("OpenAI Realtime conectada.");
      break;
    case "participants":
      print(
        event.count === event.expected
          ? "O agente está escutando."
          : `Áudio pausado. O teste aguarda ${event.expected === 1 ? "uma pessoa" : "duas pessoas"} além do bot.`,
      );
      break;
    case "response":
      print(`Fim de turno → início de áudio na OpenAI: ${event.ms} ms`);
      break;
    case "acknowledgement":
      print(`Fim de turno → início da confirmação: ${event.ms} ms`);
      break;
    case "interruption":
      print("A voz cedeu a palavra.");
      break;
    case "transcript":
      print("Transcrição ·", JSON.stringify(event.text));
      break;
    case "api-error":
      printError("Evento de erro da OpenAI ·", JSON.stringify(event.code));
      break;
    case "transcription-error":
      printError("A OpenAI não transcreveu um turno.");
      break;
    case "text-answer":
      print(`Responses API · texto concluído em ${event.ms} ms`);
      break;
    case "web-search":
      print("Responses API · busca na web concluída.");
      // On the server the cited links stay out of the logs: they reveal what was asked.
      if (!serverMode) for (const url of event.sources) print(`Fonte · ${url}`);
      break;
    case "text-answer-error":
      printError(`A Responses API não produziu uma resposta de texto.${event.status ? ` HTTP ${event.status}.` : ""}`);
      break;
    case "playback-error":
      printError("O navegador não reproduziu a trilha WebRTC da OpenAI.");
      break;
  }
}

async function main() {
  const envFile = await readFile(".env", "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const config = readOptions(process.argv.slice(2), { ...parseEnv(envFile), ...process.env });
  delete process.env.OPENAI_API_KEY;
  if (config.command === "help") {
    print(usage);
    return;
  }

  serverMode = config.server === true;
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    if (config.command === "profile") {
      print("Entre no Google com a conta do bot e feche a janela para salvar a sessão.");
      await prepareProfile(config, controller.signal);
    } else {
      // Stopped by the abort below in finally, also when the call ends on its own.
      if (config.server) sampleResources({ signal: controller.signal, report });
      await runAgent(config, { signal: controller.signal, report });
      print("Sessão encerrada.");
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    controller.abort();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

main().catch((error) => {
  const code = typeof error.code === "string" ? ` (${error.code})` : "";
  printError(`Agora Meet Voice${code} · ${error.message}`);
  process.exitCode = 1;
});
