import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { percentiles, print } from "./common.mjs";

const root = resolve(process.env.LAB_RESULTS ?? "experiments/latency-lab/results");
const readLines = (path) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const confirmation = existsSync(`${root}/baseline-50-confirmation/baseline.jsonl`);
const rows = [
  ...readLines(`${root}/baseline-measured/baseline.jsonl`).filter(
    (row) => !confirmation || row.count !== 50 || row.rtt !== 100,
  ),
  ...(confirmation ? readLines(`${root}/baseline-50-confirmation/baseline.jsonl`) : []),
];
for (const count of [1, 5, 20, 50])
  for (const rtt of [0, 100])
    for (const kind of ["message", "typing", "reconnect", "optimistic", "agent", "opening"]) {
      const n = rows.filter((row) => row.count === count && row.rtt === rtt && row.kind === kind).length;
      if (n !== 20) throw new Error(`Incomplete scenario ${count}/${rtt}/${kind}: ${n}`);
    }
const probes = [
  ...readLines(`${root}/baseline-measured/probe.jsonl`),
  ...(confirmation ? readLines(`${root}/baseline-50-confirmation/probe.jsonl`) : []),
];
const byEvent = new Map(
  probes.filter((p) => p.kind === "domain" && p.message === "room event appended").map((p) => [p.eventId, p]),
);
const byTrace = new Map();
for (const probe of probes) {
  const group = byTrace.get(probe.trace_id) ?? [];
  group.push(probe);
  byTrace.set(probe.trace_id, group);
}
const values = [];
const put = (row, metric, value) => {
  if (value === undefined || !Number.isFinite(value))
    throw new Error(`Missing ${metric}: ${row.count}/${row.rtt}/${row.i}`);
  if (value < -2 && metric !== "otimismo atual: vantagem sobre aguardar HTTP")
    throw new Error(`Negative ${metric}: ${value}`);
  values.push({ count: row.count, rtt: row.rtt, i: row.i, metric, value });
};
for (const row of rows) {
  if (row.kind === "message") {
    const appended = byEvent.get(row.eventId);
    if (!appended) throw new Error(`Missing append ${row.eventId}`);
    const trace = byTrace.get(appended.trace_id);
    const commit = trace.find((p) => p.operation === "COMMIT" && p.writer);
    const publish = trace.find((p) => p.kind === "publish" && p.seq === appended.seq);
    const start = row.sender.find((m) => m.kind === "fetch-start" && m.eventId === row.eventId).at;
    const end = row.sender.find((m) => m.kind === "fetch-end" && m.eventId === row.eventId).at;
    const recipient = row.recipients
      .map((list) => ({
        sse: list.find((m) => m.kind === "room.event")?.at,
        frame: list.find((m) => m.kind === "frame")?.at,
      }))
      .sort((a, b) => b.frame - a.frame)[0];
    if (
      row.recipients.some((list) => !list.some((m) => m.kind === "room.event") || !list.some((m) => m.kind === "frame"))
    )
      throw new Error("Missing recipient");
    put(row, "POST → commit", commit.at - start);
    put(row, "COMMIT (driver)", commit.durationMs);
    put(row, "commit → publicação concluída", publish.at - commit.at);
    put(row, "publicação → SSE (destinatário mais lento)", recipient.sse - publish.at);
    put(row, "SSE → frame (mesmo destinatário)", recipient.frame - recipient.sse);
    put(row, "POST → último frame entre N", recipient.frame - start);
    put(row, "POST → resposta HTTP", end - start);
    put(row, "appendEvent (log existente)", appended.durationMs);
    put(row, "espera até lock (log existente)", appended.lockWaitMs);
  } else if (row.kind === "typing") {
    const fetchEnd = row.marks.find((m) => m.kind === "fetch-end" && m.path.endsWith("/typing"));
    if (fetchEnd) put(row, "typing: POST → resposta HTTP", fetchEnd.at - row.start);
    if (row.observed) {
      const incoming = row.marks.find((m) => m.kind === "room.typing" && m.typing.length > 0);
      put(row, "typing: POST → SSE", incoming.at - row.start);
      // A frame may run just after the marker is saved; SSE duration is the primary typing observation.
    }
  } else if (row.kind === "reconnect") {
    const ready = row.marks.find((m) => m.kind === "ready");
    const presence = row.marks.find((m) => m.kind === "room.presence" && m.present.length > 0);
    const event = row.marks.find((m) => m.kind === "room.event" && m.eventId === row.eventId);
    const frame = row.marks.find((m) => m.kind === "frame" && m.id === row.token);
    put(row, "reconexão: erro → ready (inclui backoff)", ready.at - row.start);
    put(row, "reconexão: ready → frame do evento perdido", frame.at - ready.at);
    put(row, "reconexão: erro → frame do evento perdido", frame.at - row.start);
    put(row, "presença: ready → lista SSE inicial", presence.at - ready.at);
    const connect = row.marks.find((m) => m.kind === "connect");
    if (connect) put(row, "presença: abrir SSE → lista SSE inicial", presence.at - connect.at);
    put(row, "replay: SSE → frame", frame.at - event.at);
  } else if (row.kind === "optimistic") {
    const enter = row.marks.find((m) => m.kind === "enter");
    const frame = row.marks.find((m) => m.kind === "frame" && m.id === row.token);
    const post = row.marks.find((m) => m.kind === "fetch-end" && m.eventId);
    put(row, "otimismo atual: Enter → frame pendente", frame.at - enter.at);
    put(row, "otimismo atual: Enter → confirmação HTTP", post.at - enter.at);
    put(row, "otimismo atual: vantagem sobre aguardar HTTP", post.at - frame.at);
  } else if (row.kind === "agent") {
    const workflowCreated = row.workflow.find((event) => event.type === 1)?.at;
    const workflowStarted = row.workflow.find((event) => event.type === 6)?.at;
    const firstActivity = row.workflow.find((event) => event.type === 12)?.at;
    const frame = row.marks.find((m) => m.kind === "frame" && m.id === row.token);
    if (!row.modelCallAt) throw new Error("The zero-wait model was not called");
    put(row, "agent: menção → workflow criado", workflowCreated - row.start);
    put(row, "agent: workflow criado → primeiro task iniciado", workflowStarted - workflowCreated);
    put(row, "agent: menção → primeiro task do run", workflowStarted - row.start);
    put(row, "agent: primeiro task → primeira activity iniciada", firstActivity - workflowStarted);
    put(row, "agent: primeiro task → primeira chamada ao modelo", row.modelCallAt - workflowStarted);
    put(row, "agent: menção → primeira chamada ao modelo", row.modelCallAt - row.start);
    put(row, "agent: modelo chamado → primeiro texto no frame", frame.at - row.modelCallAt);
    put(row, "agent: menção → primeiro texto no frame", frame.at - row.start);
  } else if (row.kind === "opening") {
    const frame = row.marks.find((m) => m.kind === "useful-frame");
    put(row, "abertura: navegação → primeira tela útil (cache desligado)", frame.at - row.start);
    const starts = row.marks.filter((m) => m.kind === "fetch-start");
    const me = starts.find((m) => m.path === "/api/me");
    const events = starts.find((m) => m.path.endsWith("/events"));
    if (me && events) put(row, "abertura: início /me → início /events", events.at - me.at);
  }
}
const summary = [];
for (const metric of new Set(values.map((v) => v.metric))) {
  print(`\n### ${metric}\n\n| Pessoas | RTT (ms) | n | p50 | p95 | p99 |\n| ---: | ---: | ---: | ---: | ---: | ---: |`);
  for (const rtt of [0, 100])
    for (const count of [1, 5, 20, 50]) {
      const stats = percentiles(
        values.filter((v) => v.metric === metric && v.count === count && v.rtt === rtt).map((v) => v.value),
      );
      if (stats.n && stats.n !== 20) throw new Error(`Incomplete ${metric} ${count}/${rtt}: ${stats.n}`);
      summary.push({ metric, count, rtt, ...stats });
      const fmt = (n) => (n === null ? "—" : n.toFixed(2).replace(".", ","));
      print(`| ${count} | ${rtt} | ${stats.n} | ${fmt(stats.p50)} | ${fmt(stats.p95)} | ${fmt(stats.p99)} |`);
    }
}
const network = readLines(`${root}/baseline-measured/network.jsonl`);
print(
  "\n### Controle da rede: /health pelo proxy\n\n| RTT configurado | n | p50 | p95 | p99 |\n| ---: | ---: | ---: | ---: | ---: |",
);
for (const rtt of [0, 100]) {
  const stats = percentiles(network.filter((r) => r.rtt === rtt).map((r) => r.duration));
  print(`| ${rtt} | ${stats.n} | ${stats.p50.toFixed(2)} | ${stats.p95.toFixed(2)} | ${stats.p99.toFixed(2)} |`);
}
const spans = [
  ...JSON.parse(readFileSync(`${root}/baseline-measured/spans.json`, "utf8")),
  ...(confirmation ? JSON.parse(readFileSync(`${root}/baseline-50-confirmation/spans.json`, "utf8")) : []),
];
const activityNames = [
  "RunActivity:markRunWorking",
  "RunActivity:beginGeneration",
  "RunActivity:generateReplyV2",
  "chat gpt-5-mini",
  "RunActivity:postGatedReplyV3",
];
const runSpans = new Map();
for (const span of spans) {
  if (!activityNames.includes(span.name)) continue;
  const runId = span.attributes["agora.run.id"];
  const key = `${runId}:${span.name}`;
  const group = runSpans.get(key) ?? [];
  group.push(span.durationNanos / 1e6);
  runSpans.set(key, group);
}
for (const name of activityNames) {
  print(
    `\n### Agent: span existente ${name}\n\n| Pessoas | RTT | n | p50 | p95 | p99 |\n| ---: | ---: | ---: | ---: | ---: | ---: |`,
  );
  for (const rtt of [0, 100])
    for (const count of [1, 5, 20, 50]) {
      const times = rows
        .filter((r) => r.kind === "agent" && r.count === count && r.rtt === rtt)
        .flatMap((r) => runSpans.get(`${r.runId}:${name}`) ?? []);
      if (times.length !== 20) throw new Error(`Missing activity spans ${name}/${count}/${rtt}: ${times.length}`);
      const stats = percentiles(times);
      print(
        `| ${count} | ${rtt} | ${stats.n} | ${stats.p50.toFixed(2)} | ${stats.p95.toFixed(2)} | ${stats.p99.toFixed(2)} |`,
      );
      summary.push({ metric: `Agent span ${name}`, count, rtt, ...stats });
    }
}
print(
  "\n### Custo do POST /read observado durante a matriz\n\n| Pessoas | RTT | Chamadas HTTP observadas no browser | p50 browser | p95 browser | p99 browser | Spans de rota | p50 servidor | p95 servidor | p99 servidor |\n| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
);
for (const rtt of [0, 100])
  for (const count of [1, 5, 20, 50]) {
    const scenario = rows.filter((r) => r.count === count && r.rtt === rtt);
    const unique = new Map();
    const observed = scenario.flatMap((r) => [...(r.marks ?? []), ...(r.sender ?? [])]);
    for (const m of observed) if (m.kind === "fetch-end" && m.path.endsWith("/read")) unique.set(m.traceId, m);
    const browserStats = percentiles([...unique.values()].map((m) => m.at - m.start));
    const start = Math.min(...scenario.filter((r) => r.start).map((r) => r.start));
    const end = Math.max(...observed.map((m) => m.at));
    const routeStats = percentiles(
      spans
        .filter((s) => {
          if (s.name !== "POST /rooms/:roomId/read") return false;
          const at = byTrace.get(s.traceId)?.[0]?.at;
          return at >= start && at <= end;
        })
        .map((s) => s.durationNanos / 1e6),
    );
    if (browserStats.n < 20 || routeStats.n < 20) throw new Error("Missing read samples");
    const fmt = (v) => v?.toFixed(2) ?? "—";
    print(
      `| ${count} | ${rtt} | ${browserStats.n} | ${fmt(browserStats.p50)} | ${fmt(browserStats.p95)} | ${fmt(browserStats.p99)} | ${routeStats.n} | ${fmt(routeStats.p50)} | ${fmt(routeStats.p95)} | ${fmt(routeStats.p99)} |`,
    );
    summary.push(
      { metric: "POST /read browser", count, rtt, ...browserStats },
      { metric: "POST /read server", count, rtt, ...routeStats },
    );
  }
print(
  "\nA observação no browser cobre principalmente remetente e último destinatário; os spans cobrem todas as abas. Contagens têm escopos distintos. Não se deve dividir esses totais para estimar requisições por mensagem: o ciclo também inclui abertura, agent e reconexão.",
);
writeFileSync(`${root}/summary.json`, JSON.stringify(summary, null, 2));
writeFileSync(`${root}/measurements.json`, JSON.stringify(values));
