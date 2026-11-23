import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readOptions } from "../src/config.mjs";
import { costOf, readProcesses, selectedPath, summarize, usageBetween, usageCounters } from "../src/spike-metrics.mjs";
import { answerWithText } from "../src/text-brain.mjs";

const meet = "https://meet.google.com/abc-defg-hij";
const env = { OPENAI_API_KEY: "test-key" };
const prices = {
  "gpt-realtime-2.1-mini": {
    audioIn: 10,
    audioInCached: 0.3,
    audioOut: 20,
    textIn: 0.6,
    textInCached: 0.06,
    textOut: 2.4,
  },
  "gpt-6-luna": { textIn: 0.1, textInCached: 0.01, textOut: 0.5 },
  "gpt-transcribe": { perMinute: 0.0045 },
  webSearchPerCall: 0.01,
};

test("on the server, speech never reaches the logs: --transcribe is refused", () => {
  const server = { ...env, AGORA_SPIKE_SERVER: "1" };
  assert.throws(() => readOptions(["join", meet, "--guest", "--transcribe"], server), /not allowed on the server/);
  assert.throws(() => readOptions(["join", meet], { ...server, AGORA_TRANSCRIBE: "1" }), /not allowed on the server/);
  const config = readOptions(["join", meet, "--guest"], { ...server, AGORA_BROWSER_EXECUTABLE: "/usr/bin/chromium" });
  assert.equal(config.server, true);
  assert.equal(config.transcribe, false);
  assert.equal(config.browserExecutable, "/usr/bin/chromium");
  assert.equal(readOptions(["join", meet], env).server, false);
});

test("the selected ICE path tells UDP from TCP and reports the TURN hop protocol", () => {
  const stats = (local, pairExtra = {}) => [
    { id: "T", type: "transport", selectedCandidatePairId: "P" },
    {
      id: "P",
      type: "candidate-pair",
      localCandidateId: "L",
      remoteCandidateId: "R",
      currentRoundTripTime: 0.042,
      ...pairExtra,
    },
    { id: "L", type: "local-candidate", ...local },
    { id: "R", type: "remote-candidate", protocol: "udp", candidateType: "host" },
    { id: "X", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R", nominated: false },
  ];
  assert.deepEqual(selectedPath(stats({ protocol: "udp", candidateType: "srflx" })), {
    protocol: "udp",
    localType: "srflx",
    remoteType: "host",
    remoteProtocol: "udp",
    rttMs: 42,
  });
  assert.equal(selectedPath(stats({ protocol: "tcp", candidateType: "host" })).protocol, "tcp");
  assert.equal(selectedPath(stats({ protocol: "udp", candidateType: "relay", relayProtocol: "tls" })).protocol, "tls");
  assert.equal(selectedPath([{ id: "P", type: "candidate-pair", state: "in-progress" }]), null);
});

test("CPU and memory are read from /proc and grouped by process kind", async () => {
  const root = await mkdtemp(join(tmpdir(), "spike-proc-"));
  const stat = (pid, command, ticks, rssPages) => {
    const fields = Array(40).fill(0);
    fields[0] = "S";
    fields[11] = ticks;
    fields[12] = 0;
    fields[21] = rssPages;
    return `${pid} (${command}) ${fields.join(" ")}`;
  };
  for (const [pid, command] of [
    [10, "chrome"],
    [11, "node"],
    [12, "Xvfb"],
  ]) {
    await mkdir(join(root, String(pid)));
    await writeFile(join(root, String(pid), "stat"), stat(pid, command, 100, 25_600));
  }
  await mkdir(join(root, "self"));
  const before = await readProcesses(root);
  assert.equal(before.length, 3);
  const after = before.map((process) =>
    process.group === "browser" ? { ...process, ticks: process.ticks + 150 } : process,
  );
  const usage = usageBetween(before, [...after, { pid: 13, group: "browser", ticks: 999, rssBytes: 0 }], 1000);
  assert.deepEqual(usage.browser, { cpuCores: 1.5, rssMb: 100, processes: 2 });
  assert.equal(usage.node.cpuCores, 0);
});

test("only usage counters are kept, and they price each OpenAI source", () => {
  const realtime = usageCounters({
    total_tokens: 1,
    input_token_details: { audio_tokens: 1_000_000, text_tokens: 0, cached_tokens_details: { audio_tokens: 500_000 } },
    output_token_details: { audio_tokens: 100_000, text_tokens: 0 },
    note: "never kept",
  });
  assert.equal(realtime.note, undefined);
  assert.equal(realtime["input_token_details.cached_tokens_details.audio_tokens"], 500_000);
  assert.equal(costOf({ source: "realtime", usage: realtime }, prices, "gpt-realtime-2.1-mini"), 5 + 0.15 + 2);
  assert.equal(costOf({ source: "transcription", usage: { seconds: 120 } }, prices), 0.009);
  const responses = usageCounters({
    input_tokens: 2_000_000,
    input_tokens_details: { cached_tokens: 1_000_000 },
    output_tokens: 1_000_000,
  });
  assert.equal(
    costOf({ source: "responses", model: "gpt-6-luna-2026-10-01", usage: responses }, prices),
    0.1 + 0.01 + 0.5,
  );
});

test("a session log becomes latency, transport, resource and per-minute cost figures", () => {
  const line = (at, data) => `2026-11-23 metric ${JSON.stringify({ at: `2026-11-23T12:${at}Z`, ...data })}`;
  const log = [
    line("00:00", { type: "meet", state: "in-call" }),
    "Transcrição · never parsed",
    line("00:30", { type: "audible-latency", stage: "answer", ms: 1800 }),
    line("00:40", { type: "audible-latency", stage: "answer", ms: 2200 }),
    line("00:45", {
      type: "transport",
      peer: "meet",
      path: { protocol: "udp", localType: "srflx", remoteType: "host" },
    }),
    line("00:50", {
      type: "resources",
      groups: { browser: { cpuCores: 1.2, rssMb: 900 }, node: { cpuCores: 0.1, rssMb: 80 } },
    }),
    line("01:00", { type: "usage", source: "transcription", usage: { seconds: 60 } }),
    line("02:00", { type: "web-search" }),
  ].map((text) => text.replace(/^.*?(metric \{)/, "$1"));
  const summary = summarize(log, prices);
  assert.equal(summary.minutes, 2);
  assert.deepEqual(summary.audibleLatencyMs.answer, { n: 2, min: 1800, median: 2200, p90: 2200, max: 2200 });
  assert.deepEqual(summary.transport, { "meet udp/srflx->host": 1 });
  assert.equal(summary.resources.total.cpuCores.max, 1.3);
  assert.equal(summary.costUsd.webSearch, 0.01);
  assert.equal(summary.usdPerMinute, Math.round(((0.0045 + 0.01) / 2) * 10_000) / 10_000);
});

test("the text brain reports the Responses usage of each answer", async () => {
  const seen = [];
  await answerWithText({ apiKey: "test-only", textModel: "gpt-6-luna", name: "Agora Lab", context: "" }, [], {
    fetcher: async () =>
      new Response(
        JSON.stringify({
          status: "completed",
          model: "gpt-6-luna",
          usage: { input_tokens: 10, output_tokens: 5 },
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Oi." }] }],
        }),
      ),
    onUsage: (usage) => seen.push(usage),
  });
  assert.deepEqual(seen, [{ model: "gpt-6-luna", usage: { input_tokens: 10, output_tokens: 5 } }]);
});
