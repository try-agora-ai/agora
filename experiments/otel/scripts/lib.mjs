// Peças comuns aos scripts do experimento: portas, infraestrutura, processos e leitura do Jaeger.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Each run writes here. The directory is git-ignored: `evidence/` holds the versioned output
// quoted in issue #8 and must not be rewritten by a new run.
export const outputDir = resolve(root, "output");
mkdirSync(outputDir, { recursive: true });

const port = (name, fallback) => Number(process.env[name] ?? fallback);
export const ports = {
  postgres: port("SPIKE_POSTGRES_PORT", 5547),
  redis: port("SPIKE_REDIS_PORT", 6393),
  jaegerUi: port("SPIKE_JAEGER_UI_PORT", 16697),
  otlpHttp: port("SPIKE_OTLP_HTTP_PORT", 4338),
  temporal: port("SPIKE_TEMPORAL_PORT", 7244),
  api: port("SPIKE_API_PORT", 3113),
  downstream: port("SPIKE_DOWNSTREAM_PORT", 3114),
};
export const jaegerUrl = `http://127.0.0.1:${ports.jaegerUi}`;
export const apiUrl = `http://127.0.0.1:${ports.api}`;

export const say = (line = "") => process.stdout.write(`${line}\n`);
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const compose = (...args) =>
  execFileSync("docker", ["compose", ...args], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      SPIKE_POSTGRES_PORT: String(ports.postgres),
      SPIKE_REDIS_PORT: String(ports.redis),
      SPIKE_JAEGER_UI_PORT: String(ports.jaegerUi),
      SPIKE_OTLP_HTTP_PORT: String(ports.otlpHttp),
    },
  });
export const infraUp = () => compose("up", "-d", "--wait");
export const infraDown = () => compose("down", "--volumes");

/**
 * Empacota a API do experimento num arquivo só, com a mesma configuração de `apps/api/build.mjs`
 * (é assim que a imagem de contêiner da API roda). `external` lista o que fica fora do pacote.
 */
export async function bundleApi({ outfile, external }) {
  const { build } = createRequire(resolve(root, "../../apps/api/package.json"))("esbuild");
  await build({
    absWorkingDir: root,
    entryPoints: ["src/api.ts"],
    outfile,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    external: ["pg-native", ...external],
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
    },
    logLevel: "error",
  });
  return outfile;
}

/** Servidor de desenvolvimento do Temporal: o binário é baixado pelo SDK na primeira vez. */
export async function startTemporal() {
  const { TestWorkflowEnvironment } = await import("@temporalio/testing");
  const env = await TestWorkflowEnvironment.createLocal({ server: { ip: "127.0.0.1", port: ports.temporal } });
  return { address: `127.0.0.1:${ports.temporal}`, env, stop: () => env.teardown() };
}

/** Variáveis de ambiente de um processo do experimento. `telemetry` liga ou desliga o `--import`. */
export function processEnv({ serviceName, temporalAddress, extra = {} }) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_NO_WARNINGS: "1",
    PORT: String(ports.api),
    LOG_LEVEL: "info",
    API_DATABASE_URL: `postgres://agora:agora@127.0.0.1:${ports.postgres}/agora_api`,
    REDIS_URL: `redis://127.0.0.1:${ports.redis}`,
    TEMPORAL_ADDRESS: temporalAddress ?? `127.0.0.1:${ports.temporal}`,
    SPIKE_DOWNSTREAM_URL: `http://127.0.0.1:${ports.downstream}`,
    OTEL_SERVICE_NAME: serviceName,
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${ports.otlpHttp}`,
    // Lote pequeno e frequente, para a demonstração não esperar os 5 s padrão.
    OTEL_BSP_SCHEDULE_DELAY: "500",
    ...extra,
  };
}

/**
 * Sobe `node [--import register.ts] <programa>` e resolve quando a linha `readyLine` aparece.
 * Devolve as linhas da saída padrão, o tempo até ficar pronto e uma função para encerrar.
 */
export function startNode({ program, env, telemetry, readyLine, logFile }) {
  const args = telemetry ? ["--import", "./src/telemetry/register.ts", program] : [program];
  const startedAt = performance.now();
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  const log = logFile ? createWriteStream(resolve(outputDir, logFile)) : undefined;
  let buffer = "";

  const ready = new Promise((resolveReady, rejectReady) => {
    const onData = (chunk) => {
      log?.write(chunk);
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        lines.push(line);
        if (line.includes(readyLine)) resolveReady(performance.now() - startedAt);
        index = buffer.indexOf("\n");
      }
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", onData);
    child.once("exit", (code) => rejectReady(new Error(`${program} exited with ${code}:\n${lines.join("\n")}`)));
  });

  const stop = () =>
    new Promise((done) => {
      if (child.exitCode !== null) return done();
      child.once("exit", () => {
        log?.end();
        done();
      });
      child.kill("SIGTERM");
    });

  return ready.then((readyMs) => ({ lines, readyMs, stop }));
}

/** Serviço externo de mentira, sem instrumentação: anota o `traceparent` que recebeu. */
export function startDownstream() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, traceparent: req.headers.traceparent });
    req.resume();
    req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'));
  });
  return new Promise((done) => {
    server.listen(ports.downstream, "127.0.0.1", () =>
      done({ seen, stop: () => new Promise((closed) => server.close(closed)) }),
    );
  });
}

// --- Jaeger (API v3, que devolve os dados no formato OTLP em JSON) ---

const hex = (base64) => Buffer.from(base64 ?? "", "base64").toString("hex");
const anyValue = (value) =>
  value.stringValue ?? value.intValue ?? value.doubleValue ?? value.boolValue ?? JSON.stringify(value);
// O Jaeger acrescenta avisos próprios (`@jaeger@warnings`) na leitura: não vieram do processo.
const attributes = (list = []) =>
  Object.fromEntries(
    list.filter((item) => !item.key.startsWith("@jaeger@")).map((item) => [item.key, anyValue(item.value)]),
  );

const KINDS = { 1: "INTERNAL", 2: "SERVER", 3: "CLIENT", 4: "PRODUCER", 5: "CONSUMER" };

function flatten(resourceSpans = []) {
  const spans = [];
  for (const resource of resourceSpans) {
    const resourceAttributes = attributes(resource.resource?.attributes);
    for (const scope of resource.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        // Conforme a versão, os ids vêm em hexadecimal ou em base64.
        const id = (value) => (value && /^[0-9a-f]+$/.test(value) ? value : hex(value));
        spans.push({
          traceId: id(span.traceId),
          spanId: id(span.spanId),
          parentSpanId: span.parentSpanId ? id(span.parentSpanId) : "",
          service: resourceAttributes["service.name"],
          scope: scope.scope?.name,
          name: span.name,
          kind: KINDS[span.kind] ?? String(span.kind ?? "").replace("SPAN_KIND_", ""),
          start: BigInt(span.startTimeUnixNano ?? 0),
          statusMessage: span.status?.message,
          attributes: attributes(span.attributes),
          events: (span.events ?? []).map((event) => ({ name: event.name, attributes: attributes(event.attributes) })),
          resource: resourceAttributes,
        });
      }
    }
  }
  return spans.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

export async function fetchTrace(traceId) {
  const response = await fetch(`${jaegerUrl}/api/v3/traces/${traceId}`);
  if (!response.ok) return [];
  const body = await response.json();
  return flatten(body.result?.resourceSpans);
}

/** Todos os spans de um serviço na última hora. */
export async function fetchServiceSpans(service) {
  const end = new Date();
  const start = new Date(end.getTime() - 60 * 60 * 1000);
  const query = new URLSearchParams({
    "query.service_name": service,
    "query.start_time_min": start.toISOString(),
    "query.start_time_max": end.toISOString(),
    "query.num_traces": "500",
  });
  const response = await fetch(`${jaegerUrl}/api/v3/traces?${query}`);
  if (!response.ok) return [];
  const text = await response.text();
  // A busca responde em pedaços: um objeto JSON por linha.
  return text
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => flatten(JSON.parse(line).result?.resourceSpans));
}

/** Árvore de spans em texto, com serviço, tipo e atributos. */
export function renderTree(spans) {
  const ids = new Set(spans.map((span) => span.spanId));
  const children = (parent) => spans.filter((span) => span.parentSpanId === parent);
  const lines = [];
  const walk = (span, depth) => {
    const shown = Object.entries(span.attributes)
      .map(([key, value]) => `${key}=${value}`)
      .join(" ");
    lines.push(`${"  ".repeat(depth)}${span.name}  [${span.service} ${span.kind}]  ${shown}`);
    for (const child of children(span.spanId)) walk(child, depth + 1);
  };
  for (const rootSpan of spans.filter((span) => !ids.has(span.parentSpanId))) walk(rootSpan, 0);
  return lines.join("\n");
}

/** Lugares em que alguma palavra-canário aparece nos spans. */
export function findCanaries(spans, canaries) {
  const hits = [];
  for (const span of spans) {
    const places = [
      ["span name", span.name],
      ["status message", span.statusMessage ?? ""],
      ...Object.entries(span.attributes).map(([key, value]) => [`attribute ${key}`, String(value)]),
      ...Object.entries(span.resource).map(([key, value]) => [`resource ${key}`, String(value)]),
      ...span.events.flatMap((event) =>
        Object.entries(event.attributes).map(([key, value]) => [`event ${event.name}.${key}`, String(value)]),
      ),
    ];
    for (const [where, value] of places) {
      for (const [channel, canary] of Object.entries(canaries)) {
        if (value.includes(canary)) hits.push({ channel, where, span: span.name, scope: span.scope });
      }
    }
  }
  return hits;
}
