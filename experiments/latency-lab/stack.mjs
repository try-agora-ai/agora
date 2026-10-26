import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import pg from "pg";
import { answers, freePort, startService, stopService, waitUntil } from "../../e2e/support/processes.ts";
import { loadTestEnv } from "../../tests/config.ts";
import { record } from "./common.mjs";

// A reduced e2e/support/stack.mjs: same migrations, processes, Temporal and Vite preview;
// only this checkout's Postgres/Valkey. Rooms without Collections need no Core or Connectors.
export async function startLabStack(endpoint, output, { streamLifetimeMs = 0 } = {}) {
  const { adminUrl, redisUrl } = loadTestEnv();
  if (!adminUrl || !redisUrl) throw new Error("The checkout test infrastructure is missing");
  if (
    ![new URL(adminUrl).hostname, new URL(redisUrl).hostname].every((host) => ["127.0.0.1", "localhost"].includes(host))
  )
    throw new Error("Only local infrastructure is allowed");
  const services = [];
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const database = `agora_test_latency_${randomBytes(4).toString("hex")}`;
  let temporal;
  let madeDatabase = false;
  const stop = async () => {
    const failures = [];
    for (const service of services.reverse()) {
      try {
        await stopService(service);
        record(`${output}/cleanup.jsonl`, { name: service.name, pid: service.process.pid, stopped: true });
      } catch (error) {
        failures.push(error);
      }
    }
    if (temporal) await temporal.teardown();
    if (madeDatabase) await admin.query(`DROP DATABASE ${admin.escapeIdentifier(database)} WITH (FORCE)`);
    await admin.end();
    record(`${output}/cleanup.jsonl`, {
      database,
      dropped: madeDatabase,
      temporalStopped: Boolean(temporal),
      temporalAddress: temporal?.address,
    });
    if (failures.length) throw new AggregateError(failures, "Process cleanup failed");
  };
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
    madeDatabase = true;
    const databaseUrl = urlForDatabase(adminUrl, database);
    await applyMigrations({ databaseUrl });
    temporal = await TestWorkflowEnvironment.createLocal({ server: { ip: "127.0.0.1", port: await freePort() } });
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
    await waitUntil(api, answers(`${apiUrl}/health`), 30000);
    const vite = resolve("apps/web/node_modules/vite/bin/vite.js");
    const outDir = `${output}/web`;
    const build = startService("latency-build", "apps/web/", [vite, "build", "--outDir", outDir, "--emptyOutDir"], {
      NODE_ENV: "production",
      VITE_USER_NODE_ENV: "production",
      RAYON_NUM_THREADS: "4",
    });
    services.push(build);
    const code = await new Promise((done) => build.process.once("exit", done));
    if (code !== 0) throw new Error(build.output());
    const web = startService(
      "latency-web",
      "apps/web/",
      [vite, "preview", "--outDir", outDir, "--host", "localhost", "--port", String(webPort), "--strictPort"],
      { API_ORIGIN: apiUrl },
    );
    services.push(web);
    const webUrl = `http://localhost:${webPort}`;
    await waitUntil(web, answers(webUrl), 30000);
    return { stop, env, databaseUrl, redisUrl, temporal, webUrl, apiUrl, services };
  } catch (error) {
    await stop();
    throw error;
  }
}
