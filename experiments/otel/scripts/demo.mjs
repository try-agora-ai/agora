// Demonstração da issue #8: sobe tudo, faz as requisições, lê os rastros de volta do Jaeger e
// confere os critérios de aceite. Sai com código 1 se algum critério falhar.
//
//   node scripts/demo.mjs          roda e derruba tudo ao final
//   node scripts/demo.mjs --keep   deixa o Jaeger no ar para olhar os rastros na interface
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CANARIES } from "../src/canaries.ts";
import { ALLOWED_EVENT_ATTRIBUTES, ALLOWED_SPAN_ATTRIBUTES } from "../src/telemetry/attributes.ts";
import {
  apiUrl,
  bundleApi,
  fetchServiceSpans,
  fetchTrace,
  findCanaries,
  infraDown,
  infraUp,
  jaegerUrl,
  outputDir,
  processEnv,
  renderTree,
  say,
  sleep,
  startDownstream,
  startNode,
  startTemporal,
} from "./lib.mjs";

const keep = process.argv.includes("--keep");
const results = [];
const check = (criterion, passed, detail) => {
  results.push({ criterion, passed });
  say(`${passed ? "PASSOU" : "FALHOU"}  ${criterion}${detail ? `\n        ${detail}` : ""}`);
};
const title = (text) => say(`\n=== ${text} ===`);

async function request(path, init) {
  const response = await fetch(`${apiUrl}${path}`, init);
  const text = await response.text();
  return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text };
}

/** As mesmas requisições em toda fase; devolve a resposta da que inicia o workflow. */
async function exercise({ withWorkflow }) {
  await request("/health");
  await request(`/example/greeting?name=${CANARIES.queryString}`);
  await request(`/spike/items/42?note=${CANARIES.queryString}`);
  await request("/spike/unsafe-sql");
  await request("/spike/db-error");
  await request("/spike/boom");
  await request("/nope/123");
  if (!withWorkflow) return undefined;
  const run = await request(`/spike/rooms/room_123/runs?wait=1&note=${CANARIES.queryString}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${CANARIES.requestHeader}` },
    body: JSON.stringify({ text: CANARIES.requestBody }),
  });
  return run.body;
}

/** Sobe API (e worker), exercita, encerra (o que envia os spans pendentes) e devolve o que saiu. */
async function phase({ name, extra = {}, withWorkflow = true, program = "src/api.ts" }) {
  const services = { api: `agora-api-${name}`, worker: `agora-run-worker-${name}` };
  const worker = withWorkflow
    ? await startNode({
        program: "src/temporal/worker.ts",
        telemetry: true,
        readyLine: "worker listening",
        env: processEnv({ serviceName: services.worker, extra }),
        logFile: name === "main" ? "main-worker.txt" : undefined,
      })
    : undefined;
  const api = await startNode({
    program,
    telemetry: true,
    readyLine: "api listening",
    env: processEnv({ serviceName: services.api, extra }),
    logFile: name === "main" ? "main-api.txt" : undefined,
  });
  let run;
  try {
    run = await exercise({ withWorkflow });
    // O span do workflow fecha um instante depois de a resposta voltar.
    await sleep(500);
  } finally {
    await api.stop();
    await worker?.stop();
  }
  await sleep(1500);
  const spans = [...(await fetchServiceSpans(services.api)), ...(await fetchServiceSpans(services.worker))];
  const unique = [...new Map(spans.map((span) => [span.spanId, span])).values()];
  return { run, spans: unique, apiLog: api.lines, workerLog: worker?.lines ?? [] };
}

const spanNames = (spans, scope) => [...new Set(spans.filter((s) => s.scope === scope).map((s) => s.name))].sort();
const scopes = (spans) => [...new Set(spans.map((span) => span.scope))].sort();
const table = (rows) => rows.map((row) => `  ${row.join(" | ")}`).join("\n");

let temporal;
let downstream;
try {
  title("Infraestrutura");
  infraUp();
  temporal = await startTemporal();
  downstream = await startDownstream();
  say(`Postgres, Redis e Jaeger no ar (docker compose); Temporal em ${temporal.address}; interface: ${jaegerUrl}`);

  // ---------------------------------------------------------------------------------------------
  title("Fase 1 — configuração recomendada (lista de permitidos ligada)");
  const main = await phase({ name: "main" });
  const traceId = main.run.traceId;
  const trace = await fetchTrace(traceId);
  writeFileSync(resolve(outputDir, "trace-main.json"), `${JSON.stringify(trace, bigintAsString, 2)}\n`);
  say(`\nRastro ${traceId} (${trace.length} spans):\n`);
  say(renderTree(trace));
  say();

  const byId = new Map(trace.map((span) => [span.spanId, span]));
  const ancestors = (span) => {
    const chain = [];
    for (let current = byId.get(span.parentSpanId); current; current = byId.get(current.parentSpanId)) {
      chain.push(current.name);
    }
    return chain;
  };
  const find = (predicate) => trace.find(predicate);
  const server = find((s) => s.kind === "SERVER");
  const pgQuery = find((s) => s.scope === "@opentelemetry/instrumentation-pg" && s.name.startsWith("pg.query"));
  const redisCommand = find((s) => s.scope === "@opentelemetry/instrumentation-redis");
  const startWorkflow = find((s) => s.name === "StartWorkflow:spikeRun");
  const runWorkflow = find((s) => s.name === "RunWorkflow:spikeRun");
  const runActivity = find((s) => s.name === "RunActivity:callDownstream");
  const outbound = trace.filter((s) => s.kind === "CLIENT" && String(s.attributes["server.port"]) === downstreamPort());
  const chainOk =
    Boolean(server && pgQuery && redisCommand && startWorkflow && runWorkflow && runActivity) &&
    pgQuery.parentSpanId === server.spanId &&
    startWorkflow.parentSpanId === server.spanId &&
    runWorkflow.parentSpanId === startWorkflow.spanId &&
    ancestors(runActivity).includes("RunWorkflow:spikeRun") &&
    outbound.length === 2 &&
    outbound.every((span) => span.parentSpanId === runActivity.spanId) &&
    trace.every((span) => span.traceId === traceId) &&
    new Set(trace.map((span) => span.service)).size === 2;
  check(
    "1. Um único rastro encadeia requisição HTTP, Postgres, início do workflow, activity e chamada HTTP de saída",
    chainOk,
    `serviços no rastro: ${[...new Set(trace.map((s) => s.service))].join(", ")}; chamadas de saída sob a activity: ${outbound.map((s) => s.scope.replace("@opentelemetry/instrumentation-", "")).join(", ")}`,
  );
  const received = downstream.seen.splice(0).filter((seen) => seen.traceparent);
  check(
    "   O serviço externo recebeu o cabeçalho traceparent do mesmo rastro (fetch e node:http)",
    received.length === 2 && received.every((seen) => seen.traceparent.split("-")[1] === traceId),
    received.map((seen) => `${seen.url.split("?")[0]} ${seen.traceparent}`).join("\n        "),
  );

  const serverNames = spanNames(main.spans, "@opentelemetry/instrumentation-http").filter(
    (n) => !/^(GET|POST)$/.test(n),
  );
  const expectedNames = [
    "GET /example/greeting",
    "GET /health",
    "GET /spike/boom",
    "GET /spike/db-error",
    "GET /spike/items/:itemId",
    "GET /spike/unsafe-sql",
    "POST /spike/rooms/:roomId/runs",
  ];
  const notFound = main.spans.find(
    (s) => s.kind === "SERVER" && String(s.attributes["http.response.status_code"]) === "404",
  );
  check(
    "2. Os spans de rota têm o nome do padrão da rota, sem ids",
    JSON.stringify(serverNames) === JSON.stringify(expectedNames) &&
      !main.spans.some((s) => /42|room_123/.test(s.name)) &&
      notFound?.name === "GET",
    `nomes: ${serverNames.join(" · ")} · caminho sem rota (404): "${notFound?.name}"`,
  );

  const logLine = main.apiLog
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .find((line) => line.msg === "request completed" && line.trace_id === traceId);
  check(
    "3. Uma linha de log da requisição contém o id do rastro, e o span contém o id da requisição",
    Boolean(logLine) && logLine.requestId === server?.attributes["agora.request.id"],
    JSON.stringify(logLine),
  );

  const leaks = findCanaries(main.spans, CANARIES);
  const unknownKeys = [
    ...new Set(
      main.spans.flatMap((span) => [
        ...Object.keys(span.attributes).filter((key) => !ALLOWED_SPAN_ATTRIBUTES.has(key)),
        ...span.events.flatMap((event) =>
          Object.keys(event.attributes).filter((key) => !ALLOWED_EVENT_ATTRIBUTES.has(key)),
        ),
      ]),
    ),
  ];
  const statusMessages = main.spans.filter((span) => span.statusMessage).length;
  check(
    "4. Nenhum span exportado contém corpo de requisição, query string, parâmetro de SQL ou texto de mensagem",
    leaks.length === 0 && unknownKeys.length === 0 && statusMessages === 0,
    `${main.spans.length} spans lidos do Jaeger; palavras-canário encontradas: ${leaks.length}; atributos fora da lista: ${unknownKeys.length}; spans com texto de status: ${statusMessages}`,
  );
  const keysSeen = [...new Set(main.spans.flatMap((span) => Object.keys(span.attributes)))].sort();
  say(`\nAtributos que saíram do processo nesta fase: ${keysSeen.join(", ")}`);
  say(`Atributos de recurso: ${Object.keys(main.spans[0]?.resource ?? {}).join(", ")}`);

  const logLeaks = [...main.apiLog, ...main.workerLog].flatMap((line) =>
    Object.entries(CANARIES)
      .filter(([, canary]) => line.includes(canary))
      .map(([channel]) => `${channel} em: ${line.slice(0, 160)}`),
  );
  say(
    `\nPalavras-canário nos LOGS (fora do critério, mas relevante): ${logLeaks.length}${logLeaks.length ? `\n  ${[...new Set(logLeaks)].join("\n  ")}` : ""}`,
  );

  // ---------------------------------------------------------------------------------------------
  title("Fase 2 — o que as instrumentações gravam por padrão (lista de permitidos desligada)");
  const raw = await phase({ name: "raw", extra: { SPIKE_ATTRIBUTES: "raw" } });
  downstream.seen.splice(0);
  const rawLeaks = findCanaries(raw.spans, CANARIES);
  const grouped = [...new Set(rawLeaks.map((hit) => `${hit.channel} | ${hit.scope} | ${hit.where}`))].sort();
  say("canal | instrumentação | onde apareceu");
  say(table(grouped.map((row) => [row])));
  const rawKeys = [...new Set(raw.spans.flatMap((span) => Object.keys(span.attributes)))].sort();
  say(`\nAtributos que a lista remove: ${rawKeys.filter((key) => !ALLOWED_SPAN_ATTRIBUTES.has(key)).join(", ")}`);
  writeFileSync(resolve(outputDir, "raw-leaks.json"), `${JSON.stringify(rawLeaks, null, 2)}\n`);
  writeFileSync(resolve(outputDir, "spans-raw.json"), `${JSON.stringify(raw.spans, bigintAsString, 2)}\n`);
  check("   A fase sem a lista vaza (a varredura detecta de fato)", rawLeaks.length > 0);

  // ---------------------------------------------------------------------------------------------
  title("Fase 3 — sem o gancho de ESM (module.register)");
  const noHook = await phase({ name: "nohook", extra: { SPIKE_ESM_HOOK: "off" }, withWorkflow: false });
  say(`instrumentações que produziram spans COM o gancho: ${scopes(main.spans).join(", ")}`);
  say(`instrumentações que produziram spans SEM o gancho: ${scopes(noHook.spans).join(", ") || "(nenhuma)"}`);

  // ---------------------------------------------------------------------------------------------
  title("Fase 4 — middleware @hono/otel no lugar do nosso");
  const honoOtel = await phase({
    name: "honootel",
    extra: { SPIKE_HONO: "hono-otel", SPIKE_ATTRIBUTES: "raw" },
    withWorkflow: false,
  });
  const itemSpans = honoOtel.spans.filter(
    (span) => span.kind === "SERVER" && JSON.stringify(span.attributes).includes("/spike/items"),
  );
  say("spans SERVER de GET /spike/items/42?note=…:");
  for (const span of itemSpans) say(`  "${span.name}"  [${span.scope}]  ${JSON.stringify(span.attributes)}`);
  const honoNotFound = honoOtel.spans.filter(
    (s) => s.scope === "@hono/otel" && String(s.attributes["http.response.status_code"]) === "404",
  );
  say(`span do @hono/otel para o caminho sem rota: ${honoNotFound.map((s) => `"${s.name}"`).join(", ")}`);

  // ---------------------------------------------------------------------------------------------
  title("Fase 5 — API empacotada com esbuild, como na imagem de contêiner");
  const bundles = {
    "tudo dentro do pacote (como apps/api/build.mjs faz hoje)": [],
    "pg e @redis/client fora do pacote (external)": ["pg", "@redis/client"],
  };
  let index = 0;
  for (const [label, external] of Object.entries(bundles)) {
    index += 1;
    const program = await bundleApi({ outfile: `dist/api-bundle-${index}.mjs`, external });
    const bundled = await phase({ name: `bundle${index}`, program, withWorkflow: false });
    say(`${label}:\n  instrumentações que produziram spans: ${scopes(bundled.spans).join(", ") || "(nenhuma)"}`);
  }

  title("Resultado");
  for (const result of results) say(`${result.passed ? "PASSOU" : "FALHOU"}  ${result.criterion.trim()}`);
  if (results.some((result) => !result.passed)) process.exitCode = 1;
  say(`\nRastro principal: ${jaegerUrl}/trace/${traceId}`);
  say(`Arquivos desta execução: ${outputDir} (fora do git; evidence/ não é alterado)`);
} finally {
  await downstream?.stop();
  await temporal?.stop();
  if (keep) {
    say("\n--keep: Jaeger, Postgres e Redis continuam no ar. Para derrubar: docker compose down --volumes");
  } else {
    infraDown();
  }
}

function bigintAsString(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function downstreamPort() {
  return String(new URL(processEnv({ serviceName: "x" }).SPIKE_DOWNSTREAM_URL).port);
}
