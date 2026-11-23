// Reads <runsDir>/*.summary.json and prints per-run metrics (all times in ms, wall clock at the harness).
import { readdirSync, readFileSync } from "node:fs";

const dir = process.argv[2];
if (dir === undefined) throw new Error("usage: summarize.ts <results folder>");
type Seg = { arrive: number; playStart: number; arriveEnd: number; playEnd: number };
type Mark = { who: string; clip: string; sendStart: number; speechStart: number; speechEnd: number };
type Sum = {
  run: string;
  scene: string;
  backend: string;
  labels: boolean;
  usageSeconds: number;
  marks: Mark[];
  segments: Seg[];
  delegations: { created: number; resultSent: number; backendMs: number }[];
  outTranscript: string;
};

for (const f of readdirSync(dir)
  .filter((f) => f.endsWith(".summary.json"))
  .sort()) {
  const s = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as Sum;
  const row: Record<string, unknown> = {
    run: s.run.replace(/-gpt-.*?-(\d+)$/, "-$1").slice(-40),
    usage_s: s.usageSeconds,
  };
  const q = s.marks[0];
  if (q === undefined) throw new Error("a scene without marks");
  if (s.scene === "smalltalk" || s.scene === "delegate") {
    const first = s.segments.find((g) => g.arrive > q.speechStart);
    row.first_audio_after_speech_end = first ? first.playStart - q.speechEnd : null;
    const d = s.delegations[0];
    if (d) {
      row.delegation_after_speech_end = d.created - q.speechEnd;
      row.backend_ms = d.backendMs;
      const ans = s.segments.find((g) => g.arrive > d.resultSent);
      row.answer_audio_after_result = ans ? ans.playStart - d.resultSent : null;
      row.answer_audio_after_speech_end = ans ? ans.playStart - q.speechEnd : null;
    }
  }
  if (s.scene === "interrupt") {
    const stop = s.marks.find((m) => m.clip === "stop");
    if (stop === undefined) throw new Error("an interruption scene without its stop mark");
    const before = s.segments.filter((g) => g.playStart < stop.speechStart);
    const cut = before[before.length - 1];
    row.agent_audio_stops_after_interruption_start = cut ? cut.playEnd - stop.speechStart : null;
    row.spoke_after_interruption = s.segments
      .filter((g) => g.playStart > stop.speechStart + 300)
      .map((g) => g.playStart - stop.speechEnd);
  }
  if (s.scene === "group" || s.scene === "hard") {
    const call = s.marks.find((m) => m.clip === "gcall");
    if (call === undefined) throw new Error("a group scene without its call mark");
    row.false_entries = s.segments
      .filter((g) => g.playStart < call.speechStart)
      .map((g) => `${g.playStart}-${g.playEnd}`);
    const ans = s.segments.find((g) => g.playStart > call.speechStart);
    row.answered_call_after_speech_end = ans ? ans.playStart - call.speechEnd : null;
    row.labels = s.labels;
    row.gate = (s as never as { gate?: boolean }).gate ?? false;
    row.suppressed = (s as never as { suppressedSegments?: number }).suppressedSegments ?? 0;
  }
  row.said = s.outTranscript.trim().slice(0, 160);
  process.stdout.write(`${JSON.stringify(row)}\n`);
}
