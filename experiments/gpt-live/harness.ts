// Spike #1043 track C: drives a GPT-Live session with recorded pt-BR speech, paced like a live microphone,
// and measures turn-taking, acknowledgements, delegation and interruptions. Throwaway code.
//
// bun harness.ts <scene> <backend: stub|luna> <audioDir> <outDir> [model]
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { callsByName } from "../../packages/domain/src/modules/participation/addressing";

const [scene, backend = "stub", audioDir, outDir, model = "gpt-live-1"] = process.argv.slice(2);
if (!scene || !audioDir || !outDir)
  throw new Error("usage: harness.ts <scene> <stub|luna> <audioDir> <outDir> [model]");
const KEY = process.env.OPENAI_API_KEY;
if (!KEY) throw new Error("OPENAI_API_KEY missing");
const LABELS = process.env.LABELS === "1"; // send "who is speaking" as thinking.append (per-participant audio would give this)
const GATE = process.env.GATE === "1"; // ADR-0117 rules own the floor: output is forwarded only while Dara holds it
const ACK_DELAY = process.env.ACK_DELAY ? Number(process.env.ACK_DELAY) : undefined;

const RATE = 24000;
const FRAME_MS = 20;
const FRAME_BYTES = (RATE * 2 * FRAME_MS) / 1000;
const SPEECH_RMS = 500; // int16 RMS above this counts as speech

const run = `${scene}-${backend}${LABELS ? "-labels" : ""}${process.env.GATE === "1" ? "-gate" : ""}-${model}-${Date.now()}`;
mkdirSync(outDir, { recursive: true });
const logPath = `${outDir}/${run}.jsonl`;
const log = (o: Record<string, unknown>) => appendFileSync(logPath, `${JSON.stringify({ t: now(), ...o })}\n`);

let t0 = 0;
const now = () => Math.round(performance.now() - t0);

function rms(buf: Buffer, from = 0, to = buf.length) {
  let s = 0;
  let n = 0;
  for (let i = from; i + 1 < to; i += 2) {
    const v = buf.readInt16LE(i);
    s += v * v;
    n++;
  }
  return n ? Math.sqrt(s / n) : 0;
}
async function clip(name: string) {
  const buf = Buffer.from(await Bun.file(`${audioDir}/${name}.pcm`).arrayBuffer());
  // Last frame with speech: the clip's "end of user speech".
  let lastSpeech = 0;
  for (let o = 0; o < buf.length; o += FRAME_BYTES)
    if (rms(buf, o, Math.min(o + FRAME_BYTES, buf.length)) > SPEECH_RMS) lastSpeech = o + FRAME_BYTES;
  let firstSpeech = 0;
  for (let o = 0; o < buf.length; o += FRAME_BYTES)
    if (rms(buf, o, Math.min(o + FRAME_BYTES, buf.length)) > SPEECH_RMS) {
      firstSpeech = o;
      break;
    }
  return { name, buf, speechStartMs: (firstSpeech / (RATE * 2)) * 1000, speechEndMs: (lastSpeech / (RATE * 2)) * 1000 };
}

type Step =
  | { clip: string; who: string }
  | { silence: number }
  | { waitAgentSpeechMs: number; maxWait: number } // wait until the agent has been audibly speaking this long
  | { waitAgentSilentMs: number; maxWait: number }; // wait until the agent has been quiet this long

const G = "Gabriel";
const M = "Marina";
const SCENES: Record<string, Step[]> = {
  smalltalk: [{ silence: 1500 }, { clip: "smalltalk", who: G }, { silence: 8000 }],
  delegate: [{ silence: 1500 }, { clip: "decided", who: G }, { silence: 16000 }],
  interrupt: [
    { silence: 1500 },
    { clip: "long", who: G },
    { waitAgentSpeechMs: 2500, maxWait: 20000 },
    { clip: "stop", who: G },
    { silence: 8000 },
  ],
  hard: [
    { silence: 1500 },
    { clip: "h1", who: G },
    { silence: 600 },
    { clip: "h2", who: M },
    { silence: 600 },
    { clip: "h3", who: G },
    { silence: 2500 },
    { clip: "h4", who: M },
    { silence: 600 },
    { clip: "h5", who: G },
    { silence: 5000 },
    { clip: "gcall", who: G },
    { silence: 12000 },
  ],
  group: [
    { silence: 1500 },
    { clip: "g1", who: G },
    { silence: 600 },
    { clip: "g2", who: M },
    { silence: 500 },
    { clip: "g3", who: G },
    { silence: 700 },
    { clip: "g4", who: M },
    { silence: 500 },
    { clip: "g5", who: G },
    { silence: 1800 },
    { clip: "g6", who: M },
    { silence: 600 },
    { clip: "g7", who: G },
    { silence: 5000 },
    { clip: "gcall", who: G },
    { silence: 12000 },
  ],
};

// Synthetic Room context standing in for buildRunContext (memory + Room record), for the luna backend.
const ROOM_CONTEXT = `Room "Lançamento App 2.0" (workspace Acme).
Registro da Room:
- 2026-11-03, Gabriel e Marina decidiram: lançamento público do app novo em 2 de dezembro; beta fechado com 50 clientes de 20 a 30 de novembro.
- 2026-11-05, Marina: a campanha de Black Friday começa em 24 de novembro.
- 2026-11-10, Gabriel: risco aberto — integração de pagamento ainda sem homologação do banco; se atrasar, o lançamento cai para 9 de dezembro.
Memória da agent Dara: o time prefere respostas curtas e com datas.`;

const BACKEND_INSTRUCTIONS = `Você é a Dara, colega de trabalho num workspace, ajudando uma assistente de voz que está numa reunião ao vivo do Google Meet.
A transcrição pode ter erros e frases incompletas. Use só o registro da Room e a transcrição; não invente.
Responda em português do Brasil, em no máximo duas frases curtas, com o fato e a data. Sem markdown, sem listas.
Se o registro não tiver a resposta, diga que não encontrou e pergunte o que a reunião precisa.`;

const LIVE_INSTRUCTIONS = `Você é a Dara, uma agent de IA que participa como colega numa reunião do Google Meet. Fale sempre português do Brasil, com calma e de forma direta, em frases curtas.
Você ouve uma mistura das vozes de várias pessoas. Muitas falas são entre elas, não com você.

Quando falar:
- Fale só quando alguém disser seu nome (Dara) ou estiver claramente falando com você.
- Quando as pessoas conversam entre si, fazem perguntas umas às outras ou perguntam a "alguém", fique em silêncio e continue ouvindo.
- Não comente, não resuma e não ofereça ajuda se ninguém pediu.
- Não trate pausas, tosse, ruído ou conversa paralela como pedido.

Backchannel policy: Do not produce any backchannel interjections while anyone is speaking. Stay silent until someone addresses you.

Interruption policy: Stop speaking immediately when someone interrupts. Listen to what they say.

Delegation policy:
Backend tools:
- Room: o registro da Room desta reunião (decisões, datas, tarefas, quem disse o quê) e a memória da Dara.
- Ações: anotar, criar tarefa ou registrar algo na Room.

Generate <|SpawnThinking|> when:
- Alguém pede à Dara um fato, uma decisão, uma data, um resumo ou qualquer coisa do trabalho do time.
- Alguém pede à Dara para anotar, registrar ou fazer algo.
- Uma correção muda um pedido já em andamento.

Do not generate <|SpawnThinking|> when:
- É um cumprimento ou conversa leve dirigida à Dara.
- As pessoas estão falando entre si.
- Você precisa só de um esclarecimento curto.

Generate <|SpawnThinking|> before giving an answer that depends on the Room. Do not guess the result while waiting.
Ao delegar, diga só uma confirmação curta, como "deixa eu ver", e espere o resultado.`;

const ws = new WebSocket("wss://api.openai.com/v1/live/sessions", {
  headers: { Authorization: `Bearer ${KEY}` },
} as never);
const send = (o: Record<string, unknown>) => ws.send(JSON.stringify(o));

// --- output tracking ------------------------------------------------------------------------------------------
const outChunks: Buffer[] = [];
let outBytes = 0;
let playhead = 0; // simulated FIFO player (ms since t0) — what Attendee's queue would do
let agentSpeaking = false;
let agentSpeechStartWall = 0;
let lastAgentSpeechWall = 0;
const segments: { arrive: number; playStart: number; arriveEnd: number; playEnd: number }[] = [];
let inTranscript = "";
let outTranscript = "";
const transcriptLines: string[] = [];

// --- floor gate (GATE=1) ---------------------------------------------------------------------------------------
// Utterances are cut from the input transcript by gaps; the floor opens when an utterance calls Dara by name
// (ADR-0117 addressing) and closes when a new utterance that does not call her starts after she finished replying.
const utterances: { startMs: number; endMs: number; text: string }[] = [];
let floorOpen = !GATE;
let repliedSinceOpen = false;
let suppressedSpeechMs = 0;
let suppressedSegments = 0;
let lastSuppressedWall = -10_000;
// While a line is still arriving, only the start and "name," rules apply (a dummy word blocks the end-of-line rule,
// which would match a partial "…a Dara"); the end-of-line rule runs once the transcript has been quiet for 700 ms.
function callsWhileOpen(text: string) {
  return callsByName(`${text.trim()} continua`, "Dara");
}
let lineTimer: ReturnType<typeof setTimeout> | undefined;
function onInputTranscript(d: string, startMs: number, endMs: number) {
  const last = utterances[utterances.length - 1];
  if (!last || startMs - last.endMs > 1200) {
    utterances.push({ startMs, endMs, text: d });
    if (GATE && floorOpen && repliedSinceOpen && !agentSpeaking) {
      floorOpen = false;
      log({ ev: "floor_closed" });
    }
  } else {
    last.text += d;
    last.endMs = endMs;
  }
  const cur = utterances.at(-1);
  if (cur === undefined) throw new Error("no utterance to end");
  const open = (why: string) => {
    if (!GATE || floorOpen) return;
    floorOpen = true;
    repliedSinceOpen = false;
    log({ ev: "floor_opened", why, text: cur.text });
  };
  if (callsWhileOpen(cur.text)) open("start");
  clearTimeout(lineTimer);
  lineTimer = setTimeout(() => {
    if (cur === utterances[utterances.length - 1] && callsByName(cur.text, "Dara")) open("end");
  }, 700);
}

function onOutputAudio(b64: string) {
  let buf = Buffer.from(b64, "base64");
  if (!floorOpen) {
    if (rms(buf) > SPEECH_RMS) {
      if (now() - lastSuppressedWall > 700) suppressedSegments++;
      lastSuppressedWall = now();
      suppressedSpeechMs += (buf.length / (RATE * 2)) * 1000;
    }
    buf = Buffer.alloc(buf.length); // not forwarded to the meeting
  } else if (rms(buf) > SPEECH_RMS) repliedSinceOpen = true;
  outChunks.push(buf);
  outBytes += buf.length;
  const arrive = now();
  const durMs = (buf.length / (RATE * 2)) * 1000;
  const playStart = Math.max(playhead, arrive);
  playhead = playStart + durMs;
  const speech = rms(buf) > SPEECH_RMS;
  if (speech) {
    if (!agentSpeaking || arrive - lastAgentSpeechWall > 700) {
      segments.push({ arrive, playStart, arriveEnd: arrive, playEnd: playhead });
      agentSpeechStartWall = arrive;
      log({ ev: "agent_speech_start", playStart });
    }
    agentSpeaking = true;
    lastAgentSpeechWall = arrive;
    const s = segments.at(-1);
    if (s === undefined) throw new Error("no segment to close");
    s.arriveEnd = arrive;
    s.playEnd = playhead;
  } else if (agentSpeaking && arrive - lastAgentSpeechWall > 700) {
    agentSpeaking = false;
  }
}

// --- delegation backend ---------------------------------------------------------------------------------------
async function handleDelegation(id: string) {
  const tCreated = now();
  log({ ev: "delegation.created", id });
  if (GATE && !floorOpen) {
    await Bun.sleep(300); // the transcript of the last words may still be on its way
    if (!floorOpen) {
      send({
        type: "session.thinking.append",
        event_id: `quiet_${id}`,
        delegation_id: id,
        content: "Ninguém falou com a Dara. Não responda; continue ouvindo.",
      });
      log({ ev: "delegation_refused_by_gate" });
      delegations.push({ id, created: tCreated, resultSent: -1, backendMs: -1 });
      return;
    }
  }
  let answer: string;
  if (backend === "stub") {
    await Bun.sleep(1500);
    answer =
      "Ficou decidido em 3 de novembro: lançamento público em 2 de dezembro, com beta fechado de 20 a 30 de novembro.";
  } else {
    const r = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.BACKEND_MODEL ?? "gpt-6-luna",
        reasoning: { effort: process.env.BACKEND_EFFORT ?? "none" },
        store: false,
        max_output_tokens: 300,
        instructions: BACKEND_INSTRUCTIONS,
        input: `${ROOM_CONTEXT}\n\nTranscrição recente da reunião (falas de várias pessoas, sem nome):\n${utterances
          .slice(-12)
          .map((u) => `- ${u.text.trim()}`)
          .join("\n")}`,
      }),
    });
    const j = (await r.json()) as {
      output?: { type: string; content?: { type: string; text: string }[] }[];
      usage?: unknown;
      error?: unknown;
    };
    if (!r.ok) {
      log({ ev: "backend_error", status: r.status, error: j.error });
      answer = "Não consegui consultar a Room agora.";
    } else {
      answer = (j.output ?? [])
        .flatMap((o) => o.content ?? [])
        .filter((c) => c.type === "output_text")
        .map((c) => c.text)
        .join(" ");
      log({ ev: "backend_usage", usage: j.usage });
    }
  }
  const backendMs = now() - tCreated;
  log({ ev: "backend_done", backendMs, answer });
  send({ type: "session.commentary.append", event_id: `commentary_${id}`, delegation_id: id, content: answer });
  delegations.push({ id, created: tCreated, resultSent: now(), backendMs });
}
const delegations: { id: string; created: number; resultSent: number; backendMs: number }[] = [];

// --- input pacing ---------------------------------------------------------------------------------------------
const marks: { who: string; clip: string; sendStart: number; speechStart: number; speechEnd: number }[] = [];
async function pump(buf: Buffer) {
  // Paced at real time against a monotonic schedule, so drift does not accumulate.
  for (let o = 0; o < buf.length; o += FRAME_BYTES) {
    send({
      type: "session.input_audio.append",
      audio: buf.subarray(o, Math.min(o + FRAME_BYTES, buf.length)).toString("base64"),
    });
    sentMs += FRAME_MS;
    const wait = sentMs - now();
    if (wait > 0) await Bun.sleep(wait);
  }
}
let sentMs = 0;
const silenceFrame = Buffer.alloc(FRAME_BYTES);
async function silence(ms: number) {
  for (let i = 0; i < ms / FRAME_MS; i++) await pump(silenceFrame);
}
async function silenceUntil(cond: () => boolean, maxWait: number) {
  const until = now() + maxWait;
  while (!cond() && now() < until) await pump(silenceFrame);
}

async function play() {
  sentMs = now();
  const steps = SCENES[scene];
  if (steps === undefined) throw new Error(`unknown scene: ${scene}`);
  for (const step of steps) {
    if ("clip" in step) {
      const c = await clip(step.clip);
      if (LABELS)
        send({
          type: "session.thinking.append",
          event_id: `who_${now()}`,
          delegation_id: null,
          content: `${step.who} começou a falar.`,
        });
      const sendStart = now();
      const m = {
        who: step.who,
        clip: step.clip,
        sendStart,
        speechStart: sendStart + c.speechStartMs,
        speechEnd: sendStart + c.speechEndMs,
      };
      marks.push(m);
      log({ ev: "clip", ...m });
      await pump(c.buf);
    } else if ("silence" in step) await silence(step.silence);
    else if ("waitAgentSpeechMs" in step)
      await silenceUntil(() => agentSpeaking && now() - agentSpeechStartWall >= step.waitAgentSpeechMs, step.maxWait);
    else
      await silenceUntil(() => !agentSpeaking && now() - lastAgentSpeechWall >= step.waitAgentSilentMs, step.maxWait);
  }
  send({ type: "session.close" });
}

let usageSeconds = 0;
ws.onopen = () => {
  t0 = performance.now();
  send({
    type: "session.start",
    event_id: "start",
    session: {
      model,
      instructions: LIVE_INSTRUCTIONS,
      audio: { format: { type: "audio/pcm", rate: RATE }, output: { voice: process.env.VOICE ?? "bossa" } },
      delegation:
        ACK_DELAY === undefined ? { type: "client" } : { type: "client", acknowledgement_delay_ms: ACK_DELAY },
    },
  });
};
ws.onmessage = (m) => {
  const e = JSON.parse(String(m.data));
  switch (e.type) {
    case "session.started":
      log({ ev: "started", id: e.session.id, expires_at: e.session.expires_at });
      void play();
      break;
    case "session.output_audio.delta":
      onOutputAudio(e.delta);
      break;
    case "session.input_transcript.delta":
      inTranscript += e.delta;
      onInputTranscript(e.delta, e.start_ms, e.end_ms);
      log({ ev: "in_tx", d: e.delta, s: e.start_ms, e: e.end_ms });
      break;
    case "session.output_transcript.delta":
      outTranscript += e.delta;
      log({ ev: "out_tx", d: e.delta, s: e.start_ms, e: e.end_ms });
      break;
    case "session.delegation.created":
      transcriptLines.push(`(pedido) ${inTranscript.trim()}`);
      void handleDelegation(e.delegation.id);
      break;
    case "session.usage.updated":
      usageSeconds = e.usage.seconds;
      break;
    case "session.closed":
      usageSeconds = e.usage?.seconds ?? usageSeconds;
      log({ ev: "closed", reason: e.reason, usage: e.usage });
      finish();
      break;
    case "error":
      log({ ev: "error", error: e.error });
      process.stderr.write(`error ${JSON.stringify(e.error)}\n`);
      break;
    default:
      log({ ev: e.type });
  }
};
ws.onclose = (e) => {
  log({ ev: "ws_close", code: e.code, reason: e.reason });
  finish();
};
setTimeout(() => {
  process.stderr.write("timeout\n");
  finish();
}, 120_000);

let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  const pcm = Buffer.concat(outChunks);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  writeFileSync(`${outDir}/${run}.wav`, Buffer.concat([header, pcm]));
  const summary = {
    run,
    scene,
    backend,
    labels: LABELS,
    gate: GATE,
    suppressedSegments,
    suppressedSpeechMs: Math.round(suppressedSpeechMs),
    utterances,
    usageSeconds,
    outputAudioMs: Math.round((outBytes / (RATE * 2)) * 1000),
    wallMs: now(),
    marks,
    segments,
    delegations,
    outTranscript,
    inTranscript,
  };
  writeFileSync(`${outDir}/${run}.summary.json`, JSON.stringify(summary, null, 2));
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  try {
    ws.close();
  } catch {}
  setTimeout(() => process.exit(0), 200);
}
