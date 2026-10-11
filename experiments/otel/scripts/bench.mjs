// Custo da instrumentação, medido de forma simples e na mesma máquina:
//   1. partida: tempo entre criar o processo e a linha "api listening";
//   2. por requisição: latência de requisições em sequência, com uma conexão reaproveitada.
// Modos: "sem" (sem --import), "desligada" (--import com OTEL_SDK_DISABLED=true), "ligada"
// (configuração recomendada, exportando 100% dos rastros para o Jaeger local) e "sem gancho"
// (ligada, mas sem o gancho de ESM, só para separar quanto da partida é dele).
import { apiUrl, infraDown, infraUp, processEnv, say, startNode, startTemporal } from "./lib.mjs";

const STARTS = Number(process.env.BENCH_STARTS ?? 10);
const REQUESTS = Number(process.env.BENCH_REQUESTS ?? 3000);
const WARMUP = 300;
const ROUNDS = 3;

const modes = {
  sem: { telemetry: false, extra: {} },
  desligada: { telemetry: true, extra: { OTEL_SDK_DISABLED: "true" } },
  ligada: { telemetry: true, extra: {} },
  "sem gancho": { telemetry: true, extra: { SPIKE_ESM_HOOK: "off" } },
};

const start = (mode) =>
  startNode({
    program: "src/api.ts",
    telemetry: modes[mode].telemetry,
    readyLine: "api listening",
    // Intervalo padrão do processador em lote (5 s), como seria no produto.
    env: {
      ...processEnv({ serviceName: `agora-api-bench-${mode.replaceAll(" ", "-")}`, extra: modes[mode].extra }),
      OTEL_BSP_SCHEDULE_DELAY: "",
    },
  });

const sorted = (values) => [...values].sort((a, b) => a - b);
const quantile = (values, q) => sorted(values)[Math.min(values.length - 1, Math.floor(values.length * q))];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const ms = (value) => value.toFixed(2).padStart(7);

async function measure(path) {
  const samples = [];
  for (let i = 0; i < WARMUP + REQUESTS; i += 1) {
    const startedAt = performance.now();
    const response = await fetch(`${apiUrl}${path}`);
    await response.arrayBuffer();
    if (i >= WARMUP) samples.push(performance.now() - startedAt);
  }
  return samples;
}

let temporal;
try {
  infraUp();
  temporal = await startTemporal();
  say(
    `Node ${process.version}; ${STARTS} partidas por modo; ${REQUESTS} requisições por medição (após ${WARMUP} de aquecimento); ${ROUNDS} rodadas alternadas.`,
  );

  say('\n1. Tempo de partida até "api listening" (ms)');
  say("modo       | mediana |   mín. |   máx.");
  const startup = Object.fromEntries(Object.keys(modes).map((mode) => [mode, []]));
  for (let i = 0; i < STARTS; i += 1) {
    for (const mode of Object.keys(modes)) {
      const api = await start(mode);
      startup[mode].push(api.readyMs);
      await api.stop();
    }
  }
  for (const mode of Object.keys(modes)) {
    const values = startup[mode];
    say(`${mode.padEnd(10)} | ${ms(quantile(values, 0.5))} | ${ms(Math.min(...values))} | ${ms(Math.max(...values))}`);
  }

  say("\n2. Latência por requisição (ms)");
  say("rota                         | modo      |     p50 |     p95 |   média");
  const routes = {
    "GET /example/greeting (sem E/S)": "/example/greeting?name=bench",
    "GET /spike/items/:itemId (1 SQL)": "/spike/items/1",
  };
  const totals = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const mode of ["sem", "ligada"]) {
      const api = await start(mode);
      try {
        for (const [label, path] of Object.entries(routes)) {
          const samples = await measure(path);
          const key = `${label}|${mode}`;
          totals[key] = [...(totals[key] ?? []), ...samples];
        }
      } finally {
        await api.stop();
      }
    }
  }
  for (const label of Object.keys(routes)) {
    for (const mode of ["sem", "ligada"]) {
      const values = totals[`${label}|${mode}`];
      say(
        `${label.padEnd(32)} | ${mode.padEnd(9)} | ${ms(quantile(values, 0.5))} | ${ms(quantile(values, 0.95))} | ${ms(mean(values))}`,
      );
    }
    const delta = mean(totals[`${label}|ligada`]) - mean(totals[`${label}|sem`]);
    say(`${" ".repeat(32)} | diferença de média: ${delta.toFixed(3)} ms por requisição`);
  }
} finally {
  await temporal?.stop();
  infraDown();
}
