import { randomBytes } from "node:crypto";
import { applyMigrations } from "@agora/domain";
import { urlForDatabase } from "@agora/domain/testing";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import pg from "pg";
import { loadTestEnv } from "../../tests/config.ts";
import { type StackInfo, sharedStack, shareStack } from "./config.ts";
import { answers, freePort, repoRoot, type Service, startService, stopService, waitUntil } from "./processes.ts";

// The whole Ágora for the end-to-end run (#23), each piece real: a database of its own with the real migrations,
// the test Valkey, Temporal's development server through the SDK's test environment, the API from source, the web
// built, and the sample and demo data written by their own commands. Only the identity (the direct sign-in of
// DEV_SIGN_IN, ADR-0027) and the model provider (a fake on the network) stand in for third parties; neither can be
// turned on in production.

const HOW_TO = "Copy .env.example to .env and run: bun run infra:up";

export const stackInfo = sharedStack;

export async function startStack(): Promise<() => Promise<void>> {
  const { adminUrl, redisUrl } = loadTestEnv();
  if (!adminUrl) throw new Error(`TEST_DATABASE_ADMIN_URL is missing. ${HOW_TO}`);
  if (!redisUrl) throw new Error(`TEST_REDIS_URL is missing. ${HOW_TO}`);

  const services: Service[] = [];
  const cleanups: Array<() => Promise<void>> = [];
  const stop = async () => {
    for (const service of services.reverse()) await stopService(service);
    for (const cleanup of cleanups.reverse()) await cleanup();
  };

  try {
    // A database of this run only, under the name the tests' own cleanup recognizes as a test database.
    const database = `agora_test_e2e_${randomBytes(4).toString("hex")}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect().catch((error: unknown) => {
      throw new Error(`Test Postgres is unreachable. ${HOW_TO}`, { cause: error });
    });
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
    cleanups.push(async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(database)} WITH (FORCE)`);
      await admin.end();
    });
    const databaseUrl = urlForDatabase(adminUrl, database);
    await applyMigrations({ databaseUrl });

    const temporalPort = await freePort();
    const temporal = await TestWorkflowEnvironment.createLocal({ server: { ip: "127.0.0.1", port: temporalPort } });
    cleanups.push(() => temporal.teardown());

    const [apiPort, webPort] = [await freePort(), await freePort()];
    const webUrl = `http://localhost:${webPort}`;
    const apiEnv = {
      NODE_ENV: "development",
      DEV_SIGN_IN: "true",
      LOG_LEVEL: "warn",
      HOST: "127.0.0.1",
      PORT: String(apiPort),
      API_DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      BETTER_AUTH_URL: `${webUrl}/api/auth`,
      BETTER_AUTH_SECRET: "end-to-end-only-secret-not-for-any-real-environment",
      GOOGLE_CLIENT_ID: "unused",
      GOOGLE_CLIENT_SECRET: "unused",
      MICROSOFT_CLIENT_ID: "unused",
      MICROSOFT_CLIENT_SECRET: "unused",
      TEMPORAL_ADDRESS: temporal.address,
    };
    const finished = async (name: string, dir: string, args: string[], env: Record<string, string>) => {
      const step = startService(name, dir, args, env);
      const code = await new Promise<number | null>((resolve) => step.process.once("exit", resolve));
      if (code !== 0) throw new Error(`${name} failed:\n${step.output()}`);
    };
    for (const command of ["src/seed.ts", "src/seed-demo.ts"]) await finished(command, "apps/api/", [command], apiEnv);

    const api = startService("api", "apps/api/", ["src/main.ts"], apiEnv);
    services.push(api);
    await waitUntil(api, answers(`http://127.0.0.1:${apiPort}/health`), 30_000);

    // The web as it ships, built and served by Vite's preview with the dev server's /api forwarding. The dev server
    // itself transforms each module on the first load, and under load it dropped some of those requests.
    const vite = `${repoRoot}apps/web/node_modules/vite/bin/vite.js`;
    const outDir = `${repoRoot}node_modules/.cache/e2e-web`;
    await finished("web build", "apps/web/", [vite, "build", "--outDir", outDir, "--emptyOutDir"], {});
    const web = startService(
      "web",
      "apps/web/",
      [vite, "preview", "--outDir", outDir, "--host", "localhost", "--port", String(webPort), "--strictPort"],
      { API_ORIGIN: `http://127.0.0.1:${apiPort}` },
    );
    services.push(web);
    await waitUntil(web, answers(webUrl), 60_000);

    const info: StackInfo = {
      webUrl,
      workerEnv: {
        // The test waits for the line "run worker started", at level info.
        LOG_LEVEL: "info",
        API_DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        TEMPORAL_ADDRESS: temporal.address,
        OPENAI_API_KEY: "fake-key-for-the-fake-model",
        // A restart hands the activity in flight back at once (SHUTDOWN_GRACE_MS=0); a provider that is down fails
        // the run after two attempts half a second apart, instead of four over 14 s.
        SHUTDOWN_GRACE_MS: "0",
        RUN_MODEL_MAX_ATTEMPTS: "2",
        RUN_MODEL_RETRY_INITIAL_MS: "500",
        RUN_HEARTBEAT_TIMEOUT_MS: "10000",
      },
    };
    shareStack(info);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
