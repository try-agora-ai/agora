import {
  agentSkills,
  agentTools,
  closeDb,
  createAgent,
  createJsonLogger,
  createWorkspaceWithDefaultRoom,
  resolveViewer,
} from "@agora/domain";
import { chromium } from "@playwright/test";
import { loadConfig } from "../../apps/api/src/config.ts";
import { createDeps } from "../../apps/api/src/deps.ts";
import { FakeModel } from "../../e2e/support/fake-model.ts";
import { startService, stopService, waitUntil } from "../../e2e/support/processes.ts";
import { startOtlpReceiver } from "../../packages/telemetry/src/testing/otlp-receiver.ts";
import { checked } from "./browser.mjs";
import { epoch } from "./common.mjs";
import { startLabStack } from "./stack.mjs";

export async function prepare(scope, { output, counts, streamLifetimeMs }) {
  const state = { scope, sequence: 0, modelCallAt: 0, answerId: "LAB0" };
  const model = new FakeModel({
    fallback: () => {
      state.modelCallAt = epoch();
      return { kind: "reply", text: state.answerId };
    },
  });
  const receiver = await scope.acquire(
    startOtlpReceiver,
    (value) => value.close(),
    (value) => ({ address: new URL(value.endpoint).host }),
  );
  const stack = await startLabStack(receiver.endpoint, output, scope, { streamLifetimeMs });
  const modelUrl = await scope.acquire(
    () => model.start(),
    () => model.stop(),
    (url) => ({ address: new URL(url).host }),
  );
  const worker = startService(
    "latency-run-worker",
    "apps/run-worker/",
    ["--import", "./src/instrument.ts", "src/main.ts"],
    {
      LOG_LEVEL: "info",
      API_DATABASE_URL: stack.databaseUrl,
      REDIS_URL: stack.redisUrl,
      TEMPORAL_ADDRESS: stack.temporal.address,
      OPENAI_API_KEY: "fake-lab-key",
      OPENAI_BASE_URL: modelUrl,
      SWC_NATIVE_BINDING_CACHE: `${output}/swc-cache`,
      SWC_NATIVE_BINDING_CACHE_SKIP_SECURITY_CHECK: "1",
      SHUTDOWN_GRACE_MS: "0",
      OTEL_EXPORTER_OTLP_ENDPOINT: receiver.endpoint,
      OTEL_BSP_SCHEDULE_DELAY: "200",
      RAYON_NUM_THREADS: "4",
      TOKIO_WORKER_THREADS: "4",
      UV_THREADPOOL_SIZE: "4",
    },
  );
  scope.own(() => stopService(worker), { name: worker.name, pid: worker.process.pid, group: true });
  await scope.wait(waitUntil(worker, async () => worker.output().includes('"run worker started"'), 60000));
  const deps = createDeps(loadConfig({ ...stack.env, LOG_LEVEL: "error" }), createJsonLogger({ level: "error" }));
  scope.own(async () => {
    const results = await Promise.allSettled([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        "Dependencies cleanup failed",
      );
  });
  scope.check();
  const direct = deps.identity.directSignIn;
  const people = [];
  let workspaceId = "";
  let owner;
  for (let i = 0; i < Math.max(...counts); i++) {
    scope.check();
    const { userId } = await direct.createPerson({ name: `Lab Person ${i}`, email: `person${i}@latency.test` });
    if (i) await direct.addToWorkspace({ userId, workspaceId, role: "member" });
    const response = await direct.signInAs(
      new Request(`${stack.webUrl}/api/auth/sign-in-as/user_${userId}`),
      { userId, returnTo: "/" },
      deps.logger,
    );
    if (!response) throw new Error("The lab identity cannot sign in");
    const cookies = response.headers.getSetCookie().map((line) => {
      const pair = line.split(";")[0];
      const split = pair.indexOf("=");
      return { name: pair.slice(0, split), value: pair.slice(split + 1), domain: "localhost", path: "/" };
    });
    if (!i) {
      const headers = new Headers({ cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") });
      const viewer = await resolveViewer(deps, headers);
      if (!viewer) throw new Error("No lab viewer");
      workspaceId = checked(await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Latency lab" })).id;
      owner = (await resolveViewer(deps, headers)).auth;
    }
    people.push({ id: userId, cookies });
  }
  const agent = checked(
    await createAgent({ ...deps, agentTools, agentSkills }, owner, {
      name: "Atlas",
      description: "Latency probe",
      instructions: "Answer immediately in one sentence.",
      model: "gpt-5-mini",
    }),
  );
  const browserServer = await scope.acquire(
    () =>
      chromium.launchServer({
        headless: true,
        args: [
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding",
          "--disable-backgrounding-occluded-windows",
          "--renderer-process-limit=8",
          "--no-sandbox",
        ],
      }),
    (value) => value.close(),
    (value) => ({ name: "chromium", pid: value.process().pid }),
  );
  const browser = await scope.acquire(
    () => chromium.connect(browserServer.wsEndpoint()),
    (value) => value.close(),
  );
  return Object.assign(state, { receiver, stack, worker, deps, owner, people, agent, browser });
}
