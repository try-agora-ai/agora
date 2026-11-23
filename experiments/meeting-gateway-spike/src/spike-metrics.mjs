// Spike #1229: numbers only. Nothing here reads or writes speech, transcripts, names or IP addresses.
import { readdir, readFile } from "node:fs/promises";

/** Runs in the page: the WebRTC stats needed to tell UDP from TCP or TURN, without addresses. */
export async function collectPeerStats() {
  const peers = [...(window.__spikePeers ?? [])].filter((peer) => peer.connectionState !== "closed");
  const voice = window.__spikeVoicePeer;
  const keep = ["candidate-pair", "local-candidate", "remote-candidate", "transport"];
  const fields = [
    "id",
    "type",
    "state",
    "nominated",
    "selected",
    "localCandidateId",
    "remoteCandidateId",
    "selectedCandidatePairId",
    "protocol",
    "candidateType",
    "relayProtocol",
    "currentRoundTripTime",
    "bytesSent",
    "bytesReceived",
  ];
  const all = voice && !peers.includes(voice) ? [...peers, voice] : peers;
  const result = [];
  for (const peer of all) {
    if (peer.connectionState === "closed") continue;
    const reports = [];
    (await peer.getStats()).forEach((report) => {
      if (!keep.includes(report.type)) return;
      const slim = {};
      for (const field of fields) if (report[field] !== undefined) slim[field] = report[field];
      reports.push(slim);
    });
    result.push({ peer: peer === voice ? "openai" : "meet", connection: peer.connectionState, reports });
  }
  return result;
}

/** The candidate pair the peer is actually using, as protocol and candidate types. */
export function selectedPath(reports) {
  const byId = new Map(reports.map((report) => [report.id, report]));
  const transport = reports.find((report) => report.type === "transport" && report.selectedCandidatePairId);
  const pair =
    (transport && byId.get(transport.selectedCandidatePairId)) ??
    reports.find((report) => report.type === "candidate-pair" && report.selected) ??
    reports.find((report) => report.type === "candidate-pair" && report.nominated && report.state === "succeeded");
  if (!pair) return null;
  const local = byId.get(pair.localCandidateId) ?? {};
  const remote = byId.get(pair.remoteCandidateId) ?? {};
  // A relay candidate carries the protocol to the TURN server in relayProtocol; that is the hop that leaves us.
  const protocol = local.candidateType === "relay" ? (local.relayProtocol ?? local.protocol) : local.protocol;
  return {
    protocol: protocol ?? null,
    localType: local.candidateType ?? null,
    remoteType: remote.candidateType ?? null,
    remoteProtocol: remote.protocol ?? null,
    rttMs: typeof pair.currentRoundTripTime === "number" ? Math.round(pair.currentRoundTripTime * 1000) : null,
  };
}

const TICKS_PER_SECOND = 100;

/** The entry under `key`, created by `make` on first use. */
function entryOf(record, key, make) {
  if (!(key in record)) record[key] = make();
  return record[key];
}
const PAGE_BYTES = 4096;

function groupOf(command) {
  if (/chrom/i.test(command)) return "browser";
  // Node names its main thread, so the process shows up as MainThread in /proc.
  if (command === "node" || command === "MainThread") return "node";
  if (/^Xvfb/.test(command)) return "xvfb";
  return "other";
}

/** Reads CPU ticks and resident memory of every process in the container, grouped by kind. */
export async function readProcesses(root = "/proc") {
  const entries = await readdir(root).catch(() => []);
  const processes = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = await readFile(`${root}/${entry}/stat`, "utf8").catch(() => null);
    if (!stat) continue;
    const close = stat.lastIndexOf(")");
    const command = stat.slice(stat.indexOf("(") + 1, close);
    const rest = stat
      .slice(close + 2)
      .split(" ")
      .map(Number);
    // Fields after the command: state is [0], utime [11], stime [12], rss pages [21] (proc(5), fields 14, 15, 24).
    processes.push({
      pid: Number(entry),
      group: groupOf(command),
      ticks: rest[11] + rest[12],
      rssBytes: rest[21] * PAGE_BYTES,
    });
  }
  return processes;
}

/** CPU (in cores) and RSS per group between two readings, counting a process only from when it was first seen. */
export function usageBetween(previous, current, elapsedMs) {
  const before = new Map(previous.map((process) => [process.pid, process.ticks]));
  const groups = {};
  for (const process of current) {
    const group = entryOf(groups, process.group, () => ({ cpuCores: 0, rssMb: 0, processes: 0 }));
    const delta = process.ticks - (before.get(process.pid) ?? process.ticks);
    group.cpuCores += Math.max(0, delta) / TICKS_PER_SECOND / (elapsedMs / 1000);
    group.rssMb += process.rssBytes / 1024 / 1024;
    group.processes += 1;
  }
  for (const group of Object.values(groups)) {
    group.cpuCores = Math.round(group.cpuCores * 100) / 100;
    group.rssMb = Math.round(group.rssMb);
  }
  return groups;
}

/** Container totals from cgroup v2: memory without double-counting shared pages, and CPU microseconds. */
export async function readCgroup(root = "/sys/fs/cgroup") {
  const memory = await readFile(`${root}/memory.current`, "utf8").catch(() => null);
  const cpu = await readFile(`${root}/cpu.stat`, "utf8").catch(() => null);
  const usage = cpu?.match(/^usage_usec (\d+)$/m);
  if (!memory || !usage) return null;
  return { memoryBytes: Number(memory.trim()), cpuUsec: Number(usage[1]) };
}

/** Samples the container every `intervalMs` until the signal aborts. */
export function sampleResources({ intervalMs = 10_000, signal, report, read = readProcesses }) {
  let previous;
  let previousCgroup;
  let previousAt;
  const tick = async () => {
    const current = await read();
    const cgroup = await readCgroup();
    const now = Date.now();
    if (previous) {
      const elapsedMs = now - previousAt;
      const container =
        cgroup && previousCgroup
          ? {
              cpuCores: Math.round(((cgroup.cpuUsec - previousCgroup.cpuUsec) / 1000 / elapsedMs) * 100) / 100,
              memoryMb: Math.round(cgroup.memoryBytes / 1024 / 1024),
            }
          : undefined;
      report({ type: "resources", groups: usageBetween(previous, current, elapsedMs), container });
    }
    previous = current;
    previousCgroup = cgroup;
    previousAt = now;
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  signal?.addEventListener("abort", () => clearInterval(timer), { once: true });
  return () => clearInterval(timer);
}

/** Only the usage counters of an OpenAI usage object, never anything else in the response. */
export function usageCounters(usage) {
  if (!usage || typeof usage !== "object") return null;
  const counters = {};
  const walk = (value, prefix) => {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "number") counters[prefix + key] = item;
      else if (item && typeof item === "object" && !Array.isArray(item)) walk(item, `${prefix + key}.`);
    }
  };
  walk(usage, "");
  return counters;
}

const n = (value) => (typeof value === "number" ? value : 0);

/** USD of one usage metric, from the flattened counters and the price table (USD per 1M tokens). */
export function costOf({ source, model, usage }, prices, realtimeModel) {
  if (!usage) return 0;
  if (source === "transcription") {
    // gpt-transcribe is priced by the minute; token usage without seconds is left unpriced.
    return (n(usage.seconds) / 60) * n(prices["gpt-transcribe"]?.perMinute);
  }
  if (source === "responses") {
    const price = prices[model] ?? prices[String(model).replace(/-\d{4}-\d{2}-\d{2}$/, "")] ?? {};
    const cached = n(usage["input_tokens_details.cached_tokens"]);
    return (
      ((n(usage.input_tokens) - cached) * n(price.textIn) +
        cached * n(price.textInCached) +
        n(usage.output_tokens) * n(price.textOut)) /
      1e6
    );
  }
  const price = prices[realtimeModel] ?? {};
  const cachedAudio = n(usage["input_token_details.cached_tokens_details.audio_tokens"]);
  const cachedText = n(usage["input_token_details.cached_tokens_details.text_tokens"]);
  return (
    ((n(usage["input_token_details.audio_tokens"]) - cachedAudio) * n(price.audioIn) +
      cachedAudio * n(price.audioInCached) +
      (n(usage["input_token_details.text_tokens"]) - cachedText) * n(price.textIn) +
      cachedText * n(price.textInCached) +
      n(usage["output_token_details.audio_tokens"]) * n(price.audioOut) +
      n(usage["output_token_details.text_tokens"]) * n(price.textOut)) /
    1e6
  );
}

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, min: sorted[0], median: at(0.5), p90: at(0.9), max: sorted.at(-1) };
}

/** Summary of one session's metric lines: latency, transport, resources and OpenAI cost per minute. */
export function summarize(lines, prices, { realtimeModel = "gpt-realtime-2.1-mini" } = {}) {
  const metrics = lines.filter((line) => line.startsWith("metric ")).map((line) => JSON.parse(line.slice(7)));
  const joined = metrics.find((metric) => metric.type === "meet" && metric.state === "in-call");
  const start = Date.parse((joined ?? metrics[0])?.at);
  const end = Date.parse(metrics.at(-1)?.at);
  const minutes = Number.isFinite(start) && Number.isFinite(end) ? (end - start) / 60_000 : 0;
  const of = (type) => metrics.filter((metric) => metric.type === type);

  const audible = {};
  for (const { stage, ms } of of("audible-latency")) entryOf(audible, stage, () => []).push(ms);
  const transport = {};
  for (const { peer, path } of of("transport")) {
    const key = `${peer} ${path ? `${path.protocol}/${path.localType}->${path.remoteType}` : "none"}`;
    transport[key] = (transport[key] ?? 0) + 1;
  }
  const resources = {};
  for (const { container } of of("resources")) {
    if (!container) continue;
    const entry = entryOf(resources, "container", () => ({ cpu: [], rss: [] }));
    entry.cpu.push(container.cpuCores);
    entry.rss.push(container.memoryMb);
  }
  for (const { groups } of of("resources")) {
    let total = { cpuCores: 0, rssMb: 0 };
    for (const [name, group] of Object.entries(groups)) {
      const entry = entryOf(resources, name, () => ({ cpu: [], rss: [] }));
      entry.cpu.push(group.cpuCores);
      entry.rss.push(group.rssMb);
      total = { cpuCores: total.cpuCores + group.cpuCores, rssMb: total.rssMb + group.rssMb };
    }
    const entry = entryOf(resources, "total", () => ({ cpu: [], rss: [] }));
    entry.cpu.push(Math.round(total.cpuCores * 100) / 100);
    entry.rss.push(total.rssMb);
  }
  const cost = {
    realtime: 0,
    transcription: 0,
    responses: 0,
    webSearch: of("web-search").length * n(prices.webSearchPerCall),
  };
  const unpricedTranscriptions = of("usage").filter((m) => m.source === "transcription" && !m.usage?.seconds).length;
  for (const metric of of("usage"))
    cost[metric.source] = (cost[metric.source] ?? 0) + costOf(metric, prices, realtimeModel);
  const totalUsd = Object.values(cost).reduce((sum, value) => sum + value, 0);
  const round = (value) => Math.round(value * 10_000) / 10_000;

  return {
    minutes: Math.round(minutes * 10) / 10,
    audibleLatencyMs: Object.fromEntries(Object.entries(audible).map(([stage, values]) => [stage, stats(values)])),
    openaiStartMs: {
      response: stats(of("response").map((m) => m.ms)),
      acknowledgement: stats(of("acknowledgement").map((m) => m.ms)),
    },
    textAnswerMs: stats(of("text-answer").map((m) => m.ms)),
    transport,
    resources: Object.fromEntries(
      Object.entries(resources).map(([name, { cpu, rss }]) => [name, { cpuCores: stats(cpu), rssMb: stats(rss) }]),
    ),
    costUsd: Object.fromEntries(Object.entries(cost).map(([key, value]) => [key, round(value)])),
    unpricedTranscriptions,
    usdPerMinute: minutes > 0 ? round(totalUsd / minutes) : null,
  };
}
