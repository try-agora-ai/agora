import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMigrations } from "@agora/domain";
import { startFakeLinearMcpServer, urlForDatabase } from "@agora/domain/testing";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import pg from "pg";
import { loadTestEnv, temporalExecutable } from "../../tests/config.ts";
import { type StackInfo, sharedStack, shareStack } from "./config.ts";
import { composeImage, removeContainer, rustBinaries, startContainer } from "./docker.ts";
import { startFakeSources } from "./fake-sources.ts";
import { FAKE_STRIPE_PRICES, FakeStripe } from "./fake-stripe.ts";
import {
  answers,
  apiOrigin,
  apiReady,
  connectorsReady,
  repoRoot,
  reservePort,
  type Service,
  startProgram,
  startService,
  stopService,
  waitFor,
  waitUntil,
} from "./processes.ts";
import { buildWeb } from "./web.ts";

// The whole Ágora for the end-to-end run (#23, #261), each piece real: databases of its own with the real migrations,
// the test Valkey, Temporal's development server through the SDK's test environment, the API from source, the web
// built, the Core and the vault from the binaries of their images, the Connectors from source, an S3 server of the
// run's own, and the sample and demo data written by their own commands. Only third parties are faked,
// none of them in a way production can turn on: the identity (the direct sign-in of DEV_SIGN_IN, ADR-0027), the model
// provider (a fake on the network, started by the spec), Notion's and Google's OAuth and APIs (fakes on the network),
// Linear's MCP server (a fake on the network, its host allowed over plain HTTP as in development), and the embedder (the Core's own fake, chosen by CORE_EMBEDDER, #504).

const HOW_TO = "Copy .env.example to .env and run: bun run infra:up";

/** One token per caller of the Core, the vault and the Connectors, of this run only: each has at least 32 characters. */
const TOKENS = {
  coreApi: "e2e-core-token-of-the-api-000000000000",
  coreConnectors: "e2e-core-token-of-the-connectors-000000",
  coreRunWorker: "e2e-core-token-of-the-run-worker-000000",
  vaultApi: "e2e-vault-token-of-the-api-00000000000",
  vaultConnectors: "e2e-vault-token-of-the-connectors-00000",
  vaultRunWorker: "e2e-vault-token-of-the-worker-00000000",
  connectors: "e2e-connectors-token-of-the-api-0000000",
  linear: "lin_api_e2e-token-of-the-fake-linear-0000",
};

/** #1412: the secret the fake Stripe signs its webhooks with, and the API checks them by. */
const STRIPE_WEBHOOK_SECRET = "e2e-webhook-secret-of-the-fake-stripe-0000";

/** How often the Connectors look at Notion and Drive once synced, and sweep Notion: seconds, not minutes (#252, #254). */
const CYCLE_MS = "1000";

/** The S3 server's credentials and bucket: public, on a port of 127.0.0.1 only, for this run. */
const S3 = { accessKey: "agora", secretKey: "agora-e2e-secret", bucket: "agora-e2e" };

export const stackInfo = sharedStack;

export async function startStack(
  launchApi: (env: Record<string, string>) => Service | Promise<Service> = (env) =>
    startService(
      "api",
      "apps/api/",
      [
        "--import",
        "./src/instrument.ts",
        "--import",
        `${repoRoot}e2e/support/root-diagnostic-preload.ts`,
        "src/main.ts",
      ],
      env,
    ),
): Promise<() => Promise<void>> {
  const { adminUrl, redisUrl } = loadTestEnv();
  if (!adminUrl) throw new Error(`TEST_DATABASE_ADMIN_URL is missing. ${HOW_TO}`);
  if (!redisUrl) throw new Error(`TEST_REDIS_URL is missing. ${HOW_TO}`);

  const services: Service[] = [];
  const cleanups: Array<() => Promise<void>> = [];
  const holdPort = async () => {
    const reservation = await reservePort();
    cleanups.push(reservation.release);
    return reservation;
  };
  const stop = async () => {
    for (const service of services.reverse()) await stopService(service);
    for (const cleanup of cleanups.reverse()) await cleanup();
  };

  try {
    const runId = randomBytes(4).toString("hex");
    // Databases of this run only, one per service (ADR-0004), under names the tests' own cleanup recognizes.
    const database = `agora_test_e2e_${runId}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect().catch((error: unknown) => {
      throw new Error(`Test Postgres is unreachable. ${HOW_TO}`, { cause: error });
    });
    cleanups.push(() => admin.end());
    const databaseUrls = { api: "", core: "", credentials: "", connectors: "" };
    for (const service of ["api", "core", "credentials", "connectors"] as const) {
      const name = service === "api" ? database : `${database}_${service}`;
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)}`);
      cleanups.push(async () => {
        await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
      });
      databaseUrls[service] = urlForDatabase(adminUrl, name);
    }
    const databaseUrl = databaseUrls.api;
    await applyMigrations({ databaseUrl });

    const temporalPort = await holdPort();
    await temporalPort.release();
    const temporal = await TestWorkflowEnvironment.createLocal({
      server: { ip: "127.0.0.1", port: temporalPort.port, executable: temporalExecutable() },
    });
    cleanups.push(() => temporal.teardown());

    // The Connectors' S3 server, of this run: nothing of it reaches the development one. It is removed by its name,
    // also when it failed to start halfway.
    const containers = { s3: `agora-e2e-${runId}-s3` };
    cleanups.push(() => removeContainer(containers.s3));
    const s3 = await startContainer({
      name: containers.s3,
      image: await composeImage("versity/versitygw:"),
      ports: [7070],
      env: { ROOT_ACCESS_KEY_ID: S3.accessKey, ROOT_SECRET_ACCESS_KEY: S3.secretKey },
      entrypoint: ["/bin/sh", "-c", `mkdir -p /data/${S3.bucket} && exec versitygw --port :7070 posix /data`],
    });
    const s3Url = `http://127.0.0.1:${s3[7070]}`;

    const sources = await startFakeSources();
    cleanups.push(() => sources.close());
    const linear = await startFakeLinearMcpServer(TOKENS.linear);
    cleanups.push(() => linear.close());
    // #1412 (ADR-0172): Stripe faked on the network, for the checkout of the first run's plan step.
    const stripe = await new FakeStripe(STRIPE_WEBHOOK_SECRET).start();
    cleanups.push(() => stripe.close());
    // The spec is in another process: this local observer reads the fake's actual calls, never a browser intercept.
    const linearObserver = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(linear.calls));
    });
    cleanups.push(async () => {
      linearObserver.closeAllConnections();
      await new Promise<void>((resolve) => linearObserver.close(() => resolve()));
    });
    linearObserver.listen(0, "127.0.0.1");
    await once(linearObserver, "listening");
    const observerAddress = linearObserver.address();
    if (observerAddress === null || typeof observerAddress === "string")
      throw new Error("The Linear observer has no port");

    const binaries = await rustBinaries(`${repoRoot}node_modules/.cache/e2e-rust/${runId}`, (cleanup) =>
      cleanups.push(cleanup),
    );

    const ports = {
      core: await holdPort(),
      coreTelemetry: await holdPort(),
      vault: await holdPort(),
      connectors: await holdPort(),
      web: await holdPort(),
    };
    const [corePort, coreTelemetryPort, vaultPort, connectorsPort, webPort] = [
      ports.core.port,
      ports.coreTelemetry.port,
      ports.vault.port,
      ports.connectors.port,
      ports.web.port,
    ];
    const coreUrl = `http://127.0.0.1:${corePort}`;
    const vaultUrl = `http://127.0.0.1:${vaultPort}`;
    const connectorsUrl = `http://127.0.0.1:${connectorsPort}`;

    const logs = await mkdtemp(join(tmpdir(), "agora-e2e-logs-"));
    cleanups.push(() => rm(logs, { recursive: true, force: true }));
    const apiLogFile = join(logs, "api.log");
    const connectorsLogFile = join(logs, "connectors.log");
    // Enable local trace ids without sending telemetry outside this run or retaining whole OTLP payloads.
    const collector = createServer((request, response) => {
      request.resume();
      response.end();
    });
    collector.listen(0, "127.0.0.1");
    await once(collector, "listening");
    cleanups.push(async () => {
      collector.closeAllConnections();
      await new Promise<void>((resolve) => collector.close(() => resolve()));
    });
    const collectorAddress = collector.address();
    if (collectorAddress === null || typeof collectorAddress === "string")
      throw new Error("The trace receiver has no port");
    const traceEnv = { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collectorAddress.port}` };
    const diagnosticPreload = `${repoRoot}e2e/support/root-diagnostic-preload.ts`;

    await waitFor("the run's S3 server", answers(s3Url), 60_000);
    await ports.core.release();
    const core = startProgram("core", binaries.core, ".", [], {
      CORE_PORT: String(corePort),
      CORE_DATABASE_URL: databaseUrls.core,
      CORE_CALLER_TOKENS: `api=${TOKENS.coreApi},connectors=${TOKENS.coreConnectors},run-worker=${TOKENS.coreRunWorker}`,
      CORE_EMBEDDER: "fake",
      // #332: the Core's spans, to the receiver a spec starts on this port, sent every 200 ms instead of every 5 s.
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${coreTelemetryPort}`,
      OTEL_SERVICE_NAME: "agora-core",
      OTEL_BSP_SCHEDULE_DELAY: "200",
    });
    services.push(core);
    await ports.vault.release();
    const vault = startProgram("credentials", binaries.credentials, ".", [], {
      CREDENTIALS_PORT: String(vaultPort),
      CREDENTIALS_DATABASE_URL: databaseUrls.credentials,
      CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      CREDENTIALS_CALLER_TOKENS: `api=${TOKENS.vaultApi},connectors=${TOKENS.vaultConnectors},run-worker=${TOKENS.vaultRunWorker}`,
      ...sources.oauth.vaultEnv(),
    });
    services.push(vault);
    const healthy = async (response: Response) => (await response.json()).status === "ok";
    await waitUntil(
      core,
      answers(`${coreUrl}/health`, { service: core, listening: "core listening", accepts: healthy }),
      60_000,
    );
    await waitUntil(
      vault,
      answers(`${vaultUrl}/health`, { service: vault, listening: "credentials listening", accepts: healthy }),
      60_000,
    );

    await ports.connectors.release();
    const connectors = startService(
      "connectors",
      "apps/connectors/",
      ["--import", "./src/instrument.ts", "--import", diagnosticPreload, "src/main.ts"],
      {
        ...traceEnv,
        LOG_LEVEL: "info",
        CONNECTORS_PORT: String(connectorsPort),
        CONNECTORS_DATABASE_URL: databaseUrls.connectors,
        CONNECTORS_API_TOKEN: TOKENS.connectors,
        CONNECTORS_CORE_URL: coreUrl,
        CONNECTORS_CORE_TOKEN: TOKENS.coreConnectors,
        CONNECTORS_S3_ENDPOINT: s3Url,
        CONNECTORS_S3_BUCKET: S3.bucket,
        CONNECTORS_S3_ACCESS_KEY_ID: S3.accessKey,
        CONNECTORS_S3_SECRET_ACCESS_KEY: S3.secretKey,
        CONNECTORS_S3_FORCE_PATH_STYLE: "true",
        TEMPORAL_ADDRESS: temporal.address,
        CONNECTORS_CREDENTIALS_URL: vaultUrl,
        CONNECTORS_CREDENTIALS_TOKEN: TOKENS.vaultConnectors,
        CONNECTORS_NOTION_API_URL: sources.notion.url,
        CONNECTORS_NOTION_MIN_INTERVAL_MS: "1",
        CONNECTORS_NOTION_CYCLE_INTERVAL_MS: CYCLE_MS,
        CONNECTORS_NOTION_SWEEP_INTERVAL_MS: CYCLE_MS,
        CONNECTORS_GOOGLE_DRIVE_API_URL: sources.drive.url,
        CONNECTORS_GOOGLE_SHEETS_API_URL: sources.drive.url,
        CONNECTORS_GOOGLE_DRIVE_MIN_INTERVAL_MS: "1",
        CONNECTORS_GOOGLE_SHEETS_MIN_INTERVAL_MS: "1",
        CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS: CYCLE_MS,
      },
    );
    services.push(connectors);
    connectors.process.stdout?.pipe(createWriteStream(connectorsLogFile));
    await waitUntil(connectors, connectorsReady(connectors, connectorsUrl), 60_000);

    const webUrl = `http://localhost:${webPort}`;
    const apiEnv = {
      NODE_ENV: "development",
      DEV_SIGN_IN: "true",
      // Privacy checks must see info logs too, including the line for messages mentioning agents (#393).
      LOG_LEVEL: "info",
      HOST: "127.0.0.1",
      PORT: "0",
      API_DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      BETTER_AUTH_URL: `${webUrl}/api/auth`,
      BETTER_AUTH_SECRET: "end-to-end-only-secret-not-for-any-real-environment",
      GOOGLE_CLIENT_ID: "unused",
      GOOGLE_CLIENT_SECRET: "unused",
      MICROSOFT_CLIENT_ID: "unused",
      MICROSOFT_CLIENT_SECRET: "unused",
      TEMPORAL_ADDRESS: temporal.address,
      CORE_URL: coreUrl,
      CORE_API_TOKEN: TOKENS.coreApi,
      CONNECTORS_URL: connectorsUrl,
      CONNECTORS_API_TOKEN: TOKENS.connectors,
      CREDENTIALS_URL: vaultUrl,
      CREDENTIALS_API_TOKEN: TOKENS.vaultApi,
      TOOL_SERVER_ALLOWED_HOSTS: linear.host,
      // #1413 (ADR-0173): the sign-up journeys open sign-up, which starts only with the Trial's credits enforced. The
      // seeded workspaces have no plan, so enforcement moves none of their credits.
      SIGN_UP: "open",
      BILLING_ENFORCEMENT: "on",
      // #1412: each run creates workspaces from 127.0.0.1 in a database of its own, but the per-address count lives in
      // the Valkey every run shares for a day: the default 5 would refuse the runs after the first few.
      SIGN_UP_DAILY_LIMIT_PER_IP: "1000",
      // #1412 (ADR-0172): the payments, against the fake Stripe; the key is shaped as a test key and reaches nothing.
      STRIPE_SECRET_KEY: ["sk", "test", "e2e0fake0stripe"].join("_"),
      STRIPE_WEBHOOK_SECRET,
      STRIPE_PRICE_STARTER: FAKE_STRIPE_PRICES.starter,
      STRIPE_PRICE_GROWTH: FAKE_STRIPE_PRICES.growth,
      STRIPE_PRICE_SCALE: FAKE_STRIPE_PRICES.scale,
      STRIPE_API_URL: stripe.url,
    };
    const finished = async (name: string, dir: string, args: string[], env: Record<string, string>) => {
      const step = startService(name, dir, args, env);
      const code = await new Promise<number | null>((resolve) => step.process.once("exit", resolve));
      if (code !== 0) throw new Error(`${name} failed:\n${step.output()}`);
    };
    for (const command of [
      "src/seed.ts",
      "src/seed-library-demo.ts",
      "src/seed-permissions-demo.ts",
      "src/seed-actions-demo.ts",
      "src/seed-signup-demo.ts",
    ])
      await finished(command, "apps/api/", [command], apiEnv);

    const api = await launchApi({ ...apiEnv, ...traceEnv });
    services.push(api);
    // #312: the API's log, whole, for the spec to find the email the LogMailer did not send (ADR-0014 keeps the line to
    // its kind). In a directory of this run, removed with it.
    api.process.stdout?.pipe(createWriteStream(apiLogFile));
    await waitUntil(api, apiReady(api), 30_000);
    const origin = apiOrigin(api);
    if (!origin) throw new Error("The API has no listening address");
    stripe.deliverTo(`${origin}/internal/payments/webhooks`);

    // The web built, in development mode for the direct sign-in, and served by Vite's preview with the dev server's
    // /api forwarding. The dev server itself transforms each module on the first load, and under load it dropped some
    // of those requests.
    const vite = `${repoRoot}apps/web/node_modules/vite/bin/vite.js`;
    const outDir = `${repoRoot}node_modules/.cache/e2e-web`;
    await buildWeb(outDir);
    await ports.web.release();
    const web = startService(
      "web",
      "apps/web/",
      [vite, "preview", "--outDir", outDir, "--host", "localhost", "--port", String(webPort), "--strictPort"],
      { API_ORIGIN: origin },
    );
    services.push(web);
    await waitUntil(
      web,
      answers(webUrl, {
        service: web,
        listening: `:${webPort}/`,
        accepts: async (response) => (await response.text()).includes('<div id="root"></div>'),
      }),
      60_000,
    );

    // The spec binds the receiver later; keep its port out of every service's allocation until the stack is up.
    await ports.coreTelemetry.release();

    const info: StackInfo = {
      webUrl,
      sourcesControlUrl: sources.controlUrl,
      paymentsControlUrl: stripe.controlUrl,
      toolServer: { url: linear.url, token: TOKENS.linear, callsUrl: `http://127.0.0.1:${observerAddress.port}` },
      coreTelemetryPort,
      apiLogFile,
      connectorsLogFile,
      apiEnv,
      workerEnv: {
        NODE_ENV: "development",
        TOOL_SERVER_ALLOWED_HOSTS: linear.host,
        CREDENTIALS_URL: vaultUrl,
        CREDENTIALS_RUN_WORKER_TOKEN: TOKENS.vaultRunWorker,
        // #1413 (ADR-0173): the API's sign-up mode, with the enforcement it requires, on the worker as well.
        SIGN_UP: "open",
        BILLING_ENFORCEMENT: "on",
        // The test waits for the line "run worker started", at level info.
        LOG_LEVEL: "info",
        API_DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        TEMPORAL_ADDRESS: temporal.address,
        OPENAI_API_KEY: "fake-key-for-the-fake-model",
        CORE_URL: coreUrl,
        CORE_RUN_WORKER_TOKEN: TOKENS.coreRunWorker,
        // #709: a run reads the files of the message that called its agent there, with the API's token.
        CONNECTORS_URL: connectorsUrl,
        CONNECTORS_API_TOKEN: TOKENS.connectors,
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
