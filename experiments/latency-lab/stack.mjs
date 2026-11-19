import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import pg from "pg";
import { answers, freePort, startService, stopService, waitUntil } from "../../e2e/support/processes.ts";
import { loadTestEnv, temporalExecutable } from "../../tests/config.ts";
import { record } from "./common.mjs";

// A reduced e2e/support/stack.ts: same migrations, processes, Temporal and Vite preview;
// only this checkout's Postgres/Valkey. Rooms without Collections need no Core or Connectors.
export async function startLabStack(endpoint, output, scope, { streamLifetimeMs = 0 } = {}) {
  const { adminUrl, redisUrl } = loadTestEnv();
  if (!adminUrl || !redisUrl) throw new Error("The checkout test infrastructure is missing");
  if (
    ![new URL(adminUrl).hostname, new URL(redisUrl).hostname].every((host) => ["127.0.0.1", "localhost"].includes(host))
  )
    throw new Error("Only local infrastructure is allowed");
  const services = [];
  const admin = await scope.acquire(
    async () => {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      return client;
    },
    (client) => client.end(),
  );
  const database = `agora_test_latency_${randomBytes(4).toString("hex")}`;
  // Register intent before CREATE: interruption can arrive while Postgres is finishing the command.
  scope.own(
    async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
    },
    { database },
  );
  await scope.wait(admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`));
  scope.check();
  const databaseUrl = urlForDatabase(adminUrl, database);
  // Migrations own a pool internally; let it close before dropping the database.
  await applyMigrations({ databaseUrl });
  scope.check();
  const port = await freePort();
  const temporalAddress = `127.0.0.1:${port}`;
  record(`${output}/resources.jsonl`, { temporalAddress });
  const temporal = await scope.acquire(
    () => TestWorkflowEnvironment.createLocal({ server: { ip: "127.0.0.1", port, executable: temporalExecutable() } }),
    (environment) => environment.teardown(),
  );
  const apiPort = await freePort();
  const webPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const env = {
    NODE_ENV: "development",
    DEV_SIGN_IN: "true",
    LOG_LEVEL: "info",
    HOST: "127.0.0.1",
    PORT: String(apiPort),
    API_DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    BETTER_AUTH_URL: `http://localhost:${webPort}/api/auth`,
    BETTER_AUTH_SECRET: "latency-lab-only-not-a-real-secret-000000",
    GOOGLE_CLIENT_ID: "unused",
    GOOGLE_CLIENT_SECRET: "unused",
    MICROSOFT_CLIENT_ID: "unused",
    MICROSOFT_CLIENT_SECRET: "unused",
    TEMPORAL_ADDRESS: temporal.address,
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    OTEL_BSP_SCHEDULE_DELAY: "200",
    LAB_PROBE_FILE: `${output}/probe.jsonl`,
    LAB_STREAM_LIFETIME_MS: String(streamLifetimeMs),
    RAYON_NUM_THREADS: "4",
    TOKIO_WORKER_THREADS: "4",
    UV_THREADPOOL_SIZE: "4",
  };
  const api = startService(
    "latency-api",
    "./",
    ["--import", "./apps/api/src/instrument.ts", "experiments/latency-lab/api.mjs"],
    env,
  );
  services.push(api);
  scope.own(() => stopService(api), { name: api.name, pid: api.process.pid, group: true });
  await scope.wait(waitUntil(api, answers(`${apiUrl}/health`), 30000));
  const vite = resolve("apps/web/node_modules/vite/bin/vite.js");
  const outDir = `${output}/web`;
  const build = startService("latency-build", "apps/web/", [vite, "build", "--outDir", outDir, "--emptyOutDir"], {
    NODE_ENV: "production",
    VITE_USER_NODE_ENV: "production",
    RAYON_NUM_THREADS: "4",
  });
  services.push(build);
  scope.own(() => stopService(build), { name: build.name, pid: build.process.pid, group: true });
  const code = await scope.wait(new Promise((done) => build.process.once("exit", done)));
  if (code !== 0) throw new Error(build.output());
  const web = startService(
    "latency-web",
    "apps/web/",
    [vite, "preview", "--outDir", outDir, "--host", "localhost", "--port", String(webPort), "--strictPort"],
    { API_ORIGIN: apiUrl },
  );
  services.push(web);
  scope.own(() => stopService(web), { name: web.name, pid: web.process.pid, group: true });
  const webUrl = `http://localhost:${webPort}`;
  await scope.wait(waitUntil(web, answers(webUrl), 30000));
  return { env, databaseUrl, redisUrl, temporal, webUrl, apiUrl, services };
}
