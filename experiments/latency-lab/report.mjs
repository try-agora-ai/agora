import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { AGENT_SPANS, percentiles, READ_SPAN } from "./common.mjs";
import { agentFirstSignal, cells, completedPasses, deliveryQueries, plannedCloseToReady } from "./metrics.mjs";

/** The base of 2026-10-26 (development at 117ef772), as issue #516 quotes it: p50 and p95, ms, n = 20 per cell. */
const BASE = [
  ["POST → último frame entre N", [116.7, 125.5], [363.8, 585.0]],
  ["publicação → SSE (destinatário mais lento)", [52.4, 54.4], [231.9, 371.1]],
  ["typing: POST → SSE", null, [305.3, 468.4]],
  ["reconexão: erro → ready (inclui backoff)", [1108.4, 1111.6], [1115.2, 1292.6]],
  ["agent: menção → primeiro task do run", [110.1, 142.7], [656.0, 976.5]],
  ["agent: primeiro task → primeira chamada ao modelo", [85.0, 115.3], [285.2, 597.2]],
  ["abertura: navegação → primeira tela útil (cache desligado)", [635.2, 712.7], [797.5, 1007.7]],
];
const QUERIES = "consultas ao Postgres por mensagem entregue (instância)";
const SELECTS = "SELECTs por mensagem entregue (instância)";
const PER_STREAM = "consultas ao Postgres por mensagem entregue, por stream";
const PLANNED = "fechamento planejado → ready da conexão nova";
const SIGNAL = "agent: menção → primeiro sinal no frame";
// Every tab's reads while the cell ran: opening, agent and reconnection included, so not a count per message.
const READ = "POST /read no servidor, todas as abas durante a célula";

const readLines = (path) =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const fmt = (value, digits = 1) => (value === null ? "—" : value.toFixed(digits).replace(".", ","));

/** Every observation of one pass, by metric and cell; a malformed sample throws instead of being skipped. */
function measure(pass) {
  const rows = readLines(join(pass, "baseline.jsonl"));
  const probes = readLines(join(pass, "probe.jsonl"));
  const spans = existsSync(join(pass, "spans.json")) ? JSON.parse(readFileSync(join(pass, "spans.json"), "utf8")) : [];
  const byEvent = new Map(probes.filter((p) => p.message === "room event appended").map((p) => [p.eventId, p]));
  const byTrace = new Map();
  for (const probe of probes) {
    const group = byTrace.get(probe.trace_id) ?? [];
    group.push(probe);
    byTrace.set(probe.trace_id, group);
  }
  const values = [];
  const answerFirst = [];
  const put = (row, metric, value) => {
    if (value === undefined || !Number.isFinite(value))
      throw new Error(`Missing ${metric}: ${row.count}/${row.rtt}/${row.i} in ${pass}`);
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
      if (
        row.recipients.some(
          (list) => !list.some((m) => m.kind === "room.event") || !list.some((m) => m.kind === "frame"),
        )
      )
        throw new Error("Missing recipient");
      const recipient = row.recipients
        .map((list) => ({
          sse: list.find((m) => m.kind === "room.event")?.at,
          frame: list.find((m) => m.kind === "frame")?.at,
        }))
        .sort((a, b) => b.frame - a.frame)[0];
      put(row, "POST → commit", commit.at - start);
      put(row, "COMMIT (driver)", commit.durationMs);
      put(row, "commit → publicação concluída", publish.at - commit.at);
      put(row, "publicação → SSE (destinatário mais lento)", recipient.sse - publish.at);
      put(row, "SSE → frame (mesmo destinatário)", recipient.frame - recipient.sse);
      put(row, "POST → último frame entre N", recipient.frame - start);
      put(row, "POST → resposta HTTP", end - start);
      put(row, "appendEvent (log existente)", appended.durationMs);
      put(row, "espera até lock (log existente)", appended.lockWaitMs);
      const queries = deliveryQueries(probes, row);
      put(row, QUERIES, queries.statements);
      put(row, SELECTS, queries.selects);
      put(row, PER_STREAM, queries.statements / row.count);
    } else if (row.kind === "typing") {
      const fetchEnd = row.marks.find((m) => m.kind === "fetch-end" && m.path.endsWith("/typing"));
      if (fetchEnd) put(row, "typing: POST → resposta HTTP", fetchEnd.at - row.start);
      // With one person nobody else receives the signal (the person never sees their own): no SSE to measure.
      if (row.observed) {
        const incoming = row.marks.find((m) => m.kind === "room.typing" && m.typing.length > 0);
        put(row, "typing: POST → SSE", incoming.at - row.start);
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
      if (row.requestId) {
        const appended = byEvent.get(row.requestId);
        const commit = byTrace.get(appended?.trace_id)?.find((probe) => probe.operation === "COMMIT" && probe.writer);
        if (!commit) throw new Error(`Missing mention commit: ${row.requestId}`);
        put(row, "agent: commit → filho iniciado", workflowCreated - commit.at);
      }
      put(row, "agent: menção → workflow criado", workflowCreated - row.start);
      put(row, "agent: workflow criado → primeiro task iniciado", workflowStarted - workflowCreated);
      put(row, "agent: menção → primeiro task do run", workflowStarted - row.start);
      put(row, "agent: primeiro task → primeira activity iniciada", firstActivity - workflowStarted);
      put(row, "agent: primeiro task → primeira chamada ao modelo", row.modelCallAt - workflowStarted);
      put(row, "agent: menção → primeira chamada ao modelo", row.modelCallAt - row.start);
      put(row, "agent: modelo chamado → primeiro texto no frame", frame.at - row.modelCallAt);
      put(row, "agent: menção → primeiro texto no frame", frame.at - row.start);
      const signal = agentFirstSignal(row);
      put(row, SIGNAL, signal.ms);
      if (signal.answerFirst) answerFirst.push({ count: row.count, rtt: row.rtt });
      for (const name of AGENT_SPANS)
        for (const span of spans.filter((s) => s.runId === row.runId && s.name === name))
          put(row, `span ${name}`, span.durationNanos / 1e6);
      for (const span of spans.filter((s) => s.runId === row.runId && s.name === "chat gpt-5-mini")) {
        for (const [attribute, metric] of [
          ["gen_ai.response.time_to_first_token", "agent: provider TTFT"],
          ["agora.gen_ai.time_to_last_token", "agent: provider last token"],
        ]) {
          if (span.attributes?.[attribute] !== undefined) put(row, metric, span.attributes[attribute] * 1000);
        }
      }
    } else if (row.kind === "opening") {
      const frame = row.marks.find((m) => m.kind === "useful-frame");
      put(row, "abertura: navegação → primeira tela útil (cache desligado)", frame.at - row.start);
      const starts = row.marks.filter((m) => m.kind === "fetch-start");
      const me = starts.find((m) => m.path === "/api/me");
      const events = starts.find((m) => m.path.endsWith("/events"));
      if (me && events) put(row, "abertura: início /me → início /events", events.at - me.at);
    } else if (row.kind === "planned-close") {
      put(row, PLANNED, plannedCloseToReady(probes, row));
    }
  }
  const metadata = readLines(join(pass, "metadata.jsonl"))[0];
  // POST /read: every tab's route spans while the cell ran, by the time of their trace's first probe. Only in the
  // cycle: the planned-close pass reconnects every few seconds and reads for another reason.
  for (const key of metadata.streamLifetimeMs ? [] : new Set(rows.map((row) => `${row.count}/${row.rtt}`))) {
    const scenario = rows.filter((row) => `${row.count}/${row.rtt}` === key);
    const times = scenario.flatMap((row) => [row.start, ...(row.marks ?? []).map((m) => m.at)]).filter(Number.isFinite);
    const [from, to] = [Math.min(...times), Math.max(...times)];
    for (const span of spans.filter((s) => s.name === READ_SPAN)) {
      const at = byTrace.get(span.traceId)?.[0]?.at;
      if (at >= from && at <= to) put(scenario[0], READ, span.durationNanos / 1e6);
    }
  }
  const network = readLines(join(pass, "network.jsonl"));
  const kinds = new Set(rows.map((row) => `${row.count}/${row.rtt}/${row.kind}`));
  return { values, answerFirst, network, metadata, kinds };
}

/** REPORT.md of one or more runs, from their completed passes only. */
export function buildReport(runs) {
  const passes = [];
  const interrupted = [];
  for (const run of runs) {
    const found = completedPasses(run);
    interrupted.push(...found.interrupted);
    for (const pass of found.accepted)
      passes.push({ run, pass, info: JSON.parse(readFileSync(join(run, "run.json"), "utf8")), ...measure(pass) });
  }
  const seen = new Set();
  for (const pass of passes)
    for (const kind of pass.kinds) {
      if (seen.has(kind)) throw new Error(`The same cell and step in two passes: ${kind}`);
      seen.add(kind);
    }
  const { accepted, refused } = cells(passes.flatMap((pass) => pass.values));
  const find = (metric, count, rtt) => accepted.find((c) => c.metric === metric && c.count === count && c.rtt === rtt);
  const lines = [];
  const out = (line = "") => lines.push(line);

  out("# Laboratório de latência: relatório");
  out();
  out(
    "Escrito por `experiments/latency-lab/report.mjs` a partir das passadas concluídas. Tempos em ms, percentis por posto mais próximo (com n = 20, o p95 é a 19ª observação e o p99, o máximo). Não se somam percentis de trechos. Método e limites: `experiments/latency-lab/README.md`.",
  );
  out();
  out("## Rodadas");
  out();
  out("| Passada | Commit | Árvore | Host | CPUs | Node | Pessoas | RTT | Etapas | Amostras | Vida do stream (ms) |");
  out("| --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |");
  for (const { pass, info, metadata } of passes)
    out(
      `| ${basename(info.directory)}/${basename(pass)} | \`${info.commit.slice(0, 12)}\` | ${info.dirty ? "alterada" : "limpa"} | ${info.host} | ${info.cpus} (${info.cpuCount}) | ${metadata.node} | ${metadata.counts.join(", ")} | ${metadata.rtts.join(", ")} | ${metadata.steps.join(", ")} | ${metadata.iterations} | ${metadata.streamLifetimeMs || "produção"} |`,
    );
  out();
  out(
    interrupted.length
      ? `Fora do relatório, por interrupção ou falha: ${interrupted.map((p) => `\`${basename(p)}\``).join(", ")}.`
      : "Nenhuma passada interrompida.",
  );

  out();
  out("## Comparação com a base de 26/10");
  out();
  out(
    "A base é a do laboratório de 2026-10-26 (`development` em `117ef772`), citada na #516. A coluna ±20% compara o p50.",
  );
  out();
  out("| Trecho | Pessoas | RTT | Base p50 / p95 | Agora p50 / p95 | Δ p50 | ±20% |");
  out("| --- | ---: | ---: | --- | --- | ---: | :---: |");
  for (const [metric, ...bases] of BASE)
    for (const [index, count] of [1, 50].entries()) {
      const base = bases[index];
      const now = find(metric, count, 100);
      if (!base || !now) continue;
      const delta = ((now.p50 - base[0]) * 100) / base[0];
      out(
        `| ${metric} | ${count} | 100 | ${fmt(base[0])} / ${fmt(base[1])} | ${fmt(now.p50)} / ${fmt(now.p95)} | ${delta > 0 ? "+" : ""}${fmt(delta)}% | ${Math.abs(delta) <= 20 ? "sim" : "**não**"} |`,
      );
    }

  out();
  out("## Medidas novas");
  out();
  out(
    "**Consultas por mensagem entregue:** os comandos que a instância da API mandou ao Postgres para entregar uma mensagem a todos os streams da Room (BEGIN, SELECT e COMMIT de cada leitura do log), da publicação no Valkey até a amostra assentar. Sem SQL nem parâmetros: a sonda guarda só o tipo do comando.",
  );
  out();
  out(
    "**Fechamento planejado → ready:** o servidor avisa a troca ao fim do tempo de vida (encurtado só no laboratório) e a aba abre o próximo; mede-se do aviso no servidor (ou do fechamento nas versões anteriores) ao `ready` da conexão nova, na aba da última pessoa.",
  );
  out();
  out(
    "**Menção → primeiro sinal do agent:** da menção ao frame em que a linha de escrita (`Agents working`) aparece na aba da última pessoa. O rótulo junto à menção ainda não existe na web (#392); quando a resposta chega antes da linha, conta a resposta, e a coluna diz em quantas amostras.",
  );
  for (const metric of [QUERIES, SELECTS, PER_STREAM, PLANNED, SIGNAL]) {
    const rows = accepted.filter((c) => c.metric === metric);
    if (!rows.length) continue;
    out();
    out(`### ${metric}`);
    out();
    const signal = metric === SIGNAL;
    out(`| Pessoas | RTT | n | p50 | p95 | p99 |${signal ? " Resposta antes da linha |" : ""}`);
    out(`| ---: | ---: | ---: | ---: | ---: | ---: |${signal ? " ---: |" : ""}`);
    for (const c of rows.sort((a, b) => a.rtt - b.rtt || a.count - b.count)) {
      const first = passes.flatMap((p) => p.answerFirst).filter((a) => a.count === c.count && a.rtt === c.rtt).length;
      const digits = metric === PER_STREAM ? 2 : metric === QUERIES || metric === SELECTS ? 0 : 1;
      out(
        `| ${c.count} | ${c.rtt} | ${c.n} | ${fmt(c.p50, digits)} | ${fmt(c.p95, digits)} | ${fmt(c.p99, digits)} |${signal ? ` ${first} de ${c.n} |` : ""}`,
      );
    }
  }

  out();
  out("## Todas as medidas");
  for (const metric of new Set(accepted.map((c) => c.metric))) {
    if ([QUERIES, SELECTS, PER_STREAM, PLANNED, SIGNAL].includes(metric)) continue;
    out();
    out(`### ${metric}`);
    out();
    out("| Pessoas | RTT | n | p50 | p95 | p99 |");
    out("| ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const c of accepted
      .filter((cell) => cell.metric === metric)
      .sort((a, b) => a.rtt - b.rtt || a.count - b.count))
      out(`| ${c.count} | ${c.rtt} | ${c.n} | ${fmt(c.p50, 2)} | ${fmt(c.p95, 2)} | ${fmt(c.p99, 2)} |`);
  }

  out();
  out("## Controle da rede: /health pelo proxy");
  out();
  out("| Passada | RTT configurado | n | p50 | p95 | p99 |");
  out("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const { pass, network } of passes)
    for (const rtt of new Set(network.map((r) => r.rtt))) {
      const stats = percentiles(network.filter((r) => r.rtt === rtt).map((r) => r.duration));
      out(
        `| ${basename(pass)} | ${rtt} | ${stats.n} | ${fmt(stats.p50, 2)} | ${fmt(stats.p95, 2)} | ${fmt(stats.p99, 2)} |`,
      );
    }

  out();
  out("## Células recusadas");
  out();
  if (!refused.length) out("Nenhuma: toda célula medida tem ao menos 20 observações.");
  else {
    out(
      "Menos de 20 observações válidas, ou alguma abaixo de zero (relógios de dois processos que discordaram): ficam fora das tabelas.",
    );
    out();
    out("| Medida | Pessoas | RTT | n válidas | Abaixo de zero |");
    out("| --- | ---: | ---: | ---: | ---: |");
    for (const r of refused) out(`| ${r.metric} | ${r.count} | ${r.rtt} | ${r.n} | ${r.invalid ?? 0} |`);
  }

  for (const run of runs) {
    const check = join(run, "cleanup-check.json");
    if (!existsSync(check)) continue;
    const result = JSON.parse(readFileSync(check, "utf8"));
    out();
    out(`## Limpeza de \`${basename(run)}\``);
    out();
    out(
      `Processos da rodada vivos: ${result.livePids.length}. Bancos próprios restantes: ${result.remainingDatabases.length} de ${result.ownedDatabases}. Temporal respondendo: ${result.temporalListening.length} de ${result.temporalAddresses}. Postgres (${result.postgresPort}) e Valkey (${result.valkeyPort}) do checkout: ${result.suppliedInfrastructure}.`,
    );
  }
  return `${lines.join("\n")}\n`;
}
