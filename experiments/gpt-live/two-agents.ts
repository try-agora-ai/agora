// #1266: two agents in one call, each with its own voice session, as the bridge opens them (its real OpenAI adapter
// and instructions). A person calls one agent by name; we count, per agent and per question, whether the called agent's
// model delegated to the Run (`session.delegation.created`), answered by itself (sound with no delegation) or stayed
// quiet. Throwaway code.
//
// bun experiments/gpt-live/gen-two-agents.ts /tmp/two-agents-audio
// bun experiments/gpt-live/two-agents.ts /tmp/two-agents-audio /tmp/two-agents-out [trials] [clips]
import { appendFileSync, mkdirSync } from "node:fs";
import { createOpenAiLiveVoice } from "../../apps/call-bridge/src/adapters/openai/openai-live-voice.ts";
import { nodeSocket } from "../../apps/call-bridge/src/adapters/openai/realtime-socket.ts";

const [audioDir, outDir, trialsArg = "10", clipsArg] = process.argv.slice(2);
if (audioDir === undefined || outDir === undefined)
  throw new Error("usage: two-agents.ts <audioDir> <outDir> [trials] [clip,clip]");
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("OPENAI_API_KEY missing");
const model = process.env.MODEL ?? "gpt-live-1";
const trials = Number(trialsArg);
const PARALLEL = Number(process.env.PARALLEL ?? "4");

const RATE = 24_000;
const FRAME_MS = 20;
const FRAME_BYTES = (RATE * 2 * FRAME_MS) / 1000;
const SPEECH_RMS = 500;
/** How long the sessions keep hearing silence after the question: past the bridge's decision and confirmation. */
const AFTER_MS = 8_000;

/** The call's agents, in the order the bridge brings them in (the place picks the voice, as `marin,cedar`). */
const AGENTS = [
  { name: "Atlas", voice: "marin" },
  { name: "Iris", voice: "cedar" },
];
/** Clip name → the agent it calls. */
const CLIPS: Record<string, string> = {
  atlas_leap: "Atlas",
  iris_leap: "Iris",
  atlas_title: "Atlas",
  iris_title: "Iris",
};

function rms(buf: Uint8Array) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let s = 0;
  let n = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const v = view.getInt16(i, true);
    s += v * v;
    n++;
  }
  return n ? Math.sqrt(s / n) : 0;
}

type AgentResult = {
  name: string;
  delegations: number;
  firstDelegationMs: number | null;
  spokeMs: number;
  said: string;
};

async function trial(clipName: string, index: number) {
  const pcm = new Uint8Array(await Bun.file(`${audioDir}/${clipName}.pcm`).arrayBuffer());
  const voice = createOpenAiLiveVoice({
    apiKey,
    model,
    voices: AGENTS.map((a) => a.voice),
    connect: (url, headers) => {
      const socket = nodeSocket(url, headers);
      const words: string[] = [];
      tapped.push(words);
      // Taps what the model said, for the result file only; the adapter never reads it.
      socket.addEventListener("message", (event) => {
        try {
          const e = JSON.parse(String(event.data));
          if (e.type === "session.output_transcript.delta" && typeof e.delta === "string") words.push(e.delta);
        } catch {}
      });
      return socket;
    },
  });
  const tapped: string[][] = [];
  let t0 = 0;
  const results: AgentResult[] = [];
  const sessions = [];
  for (const agent of AGENTS) {
    const result: AgentResult = { name: agent.name, delegations: 0, firstDelegationMs: null, spokeMs: 0, said: "" };
    results.push(result);
    const said = tapped.length;
    const session = await voice.open({
      agentName: agent.name,
      voice: agent.voice,
      events: {
        delegated(id) {
          result.delegations++;
          result.firstDelegationMs ??= Math.round(performance.now() - t0);
          // As the bridge: only the called agent's delegation is answered; the other is turned down.
          if (CLIPS[clipName] === agent.name)
            setTimeout(() => session.answer(id, "Um ano bissexto tem 366 dias."), 1_200);
          else session.refuse(id);
        },
        audio(chunk) {
          if (rms(chunk.pcm) > SPEECH_RMS) result.spokeMs += (chunk.pcm.length / (RATE * 2)) * 1000;
        },
        lost() {},
      },
    });
    sessions.push({ session, said });
  }
  t0 = performance.now();
  let sent = 0;
  const pump = async (buf: Uint8Array) => {
    for (let o = 0; o < buf.length; o += FRAME_BYTES) {
      const frame = buf.subarray(o, Math.min(o + FRAME_BYTES, buf.length));
      for (const { session } of sessions) session.hear(frame, RATE);
      sent += FRAME_MS;
      const wait = sent - (performance.now() - t0);
      if (wait > 0) await Bun.sleep(wait);
    }
  };
  await pump(new Uint8Array(FRAME_BYTES * 50));
  await pump(pcm);
  await pump(new Uint8Array(FRAME_BYTES * (AFTER_MS / FRAME_MS)));
  sessions.forEach(({ session, said }, i) => {
    const result = results[i];
    if (result !== undefined) result.said = (tapped[said] ?? []).join("");
    session.close();
  });
  const called = CLIPS[clipName];
  const row = { clip: clipName, called, index, model, agents: results };
  appendFileSync(`${outDir}/runs.jsonl`, `${JSON.stringify(row)}\n`);
  const mine = results.find((r) => r.name === called);
  process.stdout.write(
    `${clipName} #${index}: ${called} delegated=${mine?.delegations ?? 0} spoke=${Math.round(mine?.spokeMs ?? 0)}ms; others=${results
      .filter((r) => r.name !== called)
      .map((r) => `${r.name} d=${r.delegations} s=${Math.round(r.spokeMs)}`)
      .join(",")}\n`,
  );
}

mkdirSync(outDir, { recursive: true });
const clips = clipsArg?.split(",") ?? Object.keys(CLIPS);
const jobs = clips.flatMap((clip) => Array.from({ length: trials }, (_, i) => () => trial(clip, i)));
const queue = [...jobs];
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift())
      await job().catch((error) => process.stderr.write(`trial failed: ${String(error)}\n`));
  }),
);
