import { serve } from "@hono/node-server";
import { httpInstrumentationMiddleware } from "@hono/otel";
import { Client, Connection } from "@temporalio/client";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry-v2";
import { createApp } from "../../../apps/api/src/app.ts";
import { loadConfig } from "../../../apps/api/src/config.ts";
import { factory } from "../../../apps/api/src/http/factory.ts";
import { problem } from "../../../apps/api/src/http/problem.ts";
import {
  closeDb,
  createDb,
  createJsonLogger,
  createRedis,
  type Deps,
  errorFields,
  systemClock,
} from "../../../packages/domain/src/index.ts";
import { spikeRoutes } from "./spike-routes.ts";
import { routeSpan } from "./telemetry/hono-route.ts";
import { withTraceContext } from "./telemetry/log-correlation.ts";
import { getTelemetry } from "./telemetry/sdk.ts";

// A API de verdade (`createApp`) entra sem alteração; este arquivo só troca a casca em volta dela.
const telemetry = getTelemetry();
const config = loadConfig();
const baseLogger = createJsonLogger({ level: config.logLevel });
const logger = telemetry ? withTraceContext(baseLogger) : baseLogger;

const deps: Deps = {
  db: createDb({
    url: config.databaseUrl,
    onPoolError: (error) => logger.error("postgres pool error", errorFields(error)),
  }),
  redis: createRedis({
    url: config.redisUrl,
    onError: (error) => logger.warn("redis connection error", errorFields(error)),
  }),
  clock: systemClock,
  logger,
};

const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233" });
const temporal = new Client({
  connection,
  interceptors: telemetry ? { workflow: [new OpenTelemetryWorkflowClientInterceptor()] } : {},
});

// SPIKE_HONO escolhe como o span de rota é produzido: "own" (o nosso middleware, que renomeia o
// span de node:http), "hono-otel" (o middleware @hono/otel, que cria um segundo span) ou "none".
const mode = telemetry ? (process.env.SPIKE_HONO ?? "own") : "none";
const root = factory.createApp();
if (mode === "own") root.use(routeSpan());
if (mode === "hono-otel") root.use(httpInstrumentationMiddleware());

const app = root
  // Os mesmos tratadores da API: os de `createApp` não valem para as rotas montadas ao lado dela.
  .notFound((c) => problem(c, { status: 404, code: "not_found", title: "Not found" }))
  .onError((error, c) => {
    c.get("logger").error("unhandled error", errorFields(error));
    return problem(c, { status: 500, code: "internal_error", title: "Internal server error" });
  })
  .route("/", createApp(deps))
  .route("/spike", spikeRoutes({ ...deps, temporal }));

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info("api listening", { port: info.port, tracing: Boolean(telemetry), routeSpans: mode });
});

let closing = false;
const shutdown = (signal: string) => {
  if (closing) return;
  closing = true;
  logger.info("shutting down", { signal });
  server.close(async () => {
    await Promise.allSettled([closeDb(deps.db), deps.redis.close(), connection.close()]);
    // Sem isto os spans que ainda estão na fila do processador em lote se perdem.
    // Not a pattern for the product: with no deadline and no catch, this takes 7.5 to 10 s and
    // exits with code 1 when the collector is down or silent. The product needs both.
    await telemetry?.shutdown();
    process.exit(0);
  });
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
