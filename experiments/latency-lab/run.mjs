import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  addRoomAgent,
  addRoomMember,
  agentTools,
  closeDb,
  createAgent,
  createJsonLogger,
  createRoom,
  createWorkspaceWithDefaultRoom,
  entryAccess,
  resolveViewer,
} from "@agora/domain";
import { chromium } from "@playwright/test";
import { loadConfig } from "../../apps/api/src/config.ts";
import { createDeps } from "../../apps/api/src/deps.ts";
import { FakeModel } from "../../e2e/support/fake-model.ts";
import { startService, stopService, waitUntil } from "../../e2e/support/processes.ts";
import { startOtlpReceiver } from "../../packages/telemetry/src/testing/otlp-receiver.ts";
import { browserProbe } from "./browser-probe.mjs";
import { AGENT_SPANS, CYCLE, delay, epoch, print, READ_SPAN, record, warn } from "./common.mjs";
import { startDelayProxy } from "./proxy.mjs";
import { startLabStack } from "./stack.mjs";

const output = resolve(
  process.env.LAB_OUTPUT ?? `experiments/latency-lab/results/${new Date().toISOString().replaceAll(":", "-")}`,
);
await mkdir(output, { recursive: true });
const iterations = Number(process.env.LAB_SAMPLES ?? 20);
const counts = (process.env.LAB_PEOPLE ?? "1,5,20,50").split(",").map(Number);
const rtts = (process.env.LAB_RTTS ?? "0,100").split(",").map(Number);
const steps = new Set((process.env.LAB_STEPS ?? CYCLE.join(",")).split(","));
const streamLifetimeMs = Number(process.env.LAB_STREAM_LIFETIME_MS ?? 0);
for (const step of steps) if (![...CYCLE, "planned-close"].includes(step)) throw new Error(`Unknown step: ${step}`);
// The shortened lifetime would close the streams in the middle of the other steps' samples: its own pass.
if (steps.has("planned-close") !== Boolean(streamLifetimeMs) || (steps.has("planned-close") && steps.size > 1))
  throw new Error("planned-close runs alone, with LAB_STREAM_LIFETIME_MS");
// Spans the report reads; the rest of the export stays out of the disk.
const KEPT_SPANS = new Set([...AGENT_SPANS, READ_SPAN]);
// Long enough for every stream's last read of the log after it delivered the message.
const SETTLE_MS = 250;
let sequence = 0;
const receiver = await startOtlpReceiver();
let stack;
let browser;
let worker;
let deps;
const proxies = [];
let modelCallAt = 0;
let answerId = "LAB0";
const model = new FakeModel({
  fallback: () => {
    modelCallAt = epoch();
    return { kind: "reply", text: answerId };
  },
});
const marks = (page) => page.evaluate(() => window.lab.marks);
async function waitMark(page, predicate, timeout = 30000) {
  await page.waitForFunction(`window.lab.marks.some(${predicate})`, undefined, { timeout, polling: 10 });
}
async function api(page, path, body) {
  return page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(
        `/api${path}`,
        body === undefined
          ? {}
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
      if (!response.ok) throw new Error(`${path}: ${response.status}: ${await response.text()}`);
      return response.status === 204 ? null : response.json();
    },
    { path, body },
  );
}
const checked = (result) => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
let stopping = false;
const cleanup = async () => {
  if (stopping) return;
  stopping = true;
  if (browser) await browser.close();
  for (const proxy of proxies) await proxy.close();
  if (worker) await stopService(worker);
  await model.stop();
  if (deps) await Promise.all([closeDb(deps.db), deps.redis.close(), deps.runLauncher.close()]);
  if (stack) await stack.stop();
  // This pass's own build and SWC cache, by their exact paths: they are large and nothing reads them after the run.
  for (const owned of [`${output}/web`, `${output}/swc-cache`]) await rm(owned, { recursive: true, force: true });
  const spans = receiver.spans
    .filter((span) => KEPT_SPANS.has(span.name))
    .map(({ name, traceId, durationNanos, attributes }) => ({
      name,
      traceId,
      durationNanos,
      runId: attributes["agora.run.id"],
    }));
  await writeFile(`${output}/spans.json`, JSON.stringify(spans));
  await receiver.close();
  record(`${output}/cleanup.jsonl`, {
    harnessPid: process.pid,
    browserClosed: true,
    modelClosed: true,
    receiverClosed: true,
    workerPid: worker?.process.pid,
  });
};
const stopTimer = setInterval(() => {
  if (existsSync(`${output}/STOP`)) {
    clearInterval(stopTimer);
    process.kill(process.pid, "SIGINT");
  }
}, 500);
stopTimer.unref();
process.once("SIGTERM", () => {
  void cleanup().then(() => process.exit(143));
});
process.once("SIGINT", () => {
  void cleanup().then(() => process.exit(130));
});
try {
  print(`Output: ${output}`);
  stack = await startLabStack(receiver.endpoint, output, { streamLifetimeMs });
  const modelUrl = await model.start();
  worker = startService("latency-run-worker", "apps/run-worker/", ["--import", "./src/instrument.ts", "src/main.ts"], {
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
  });
  await waitUntil(worker, async () => worker.output().includes('"run worker started"'), 60000);
  deps = createDeps(loadConfig({ ...stack.env, LOG_LEVEL: "error" }), createJsonLogger({ level: "error" }));
  const direct = deps.identity.directSignIn;
  const people = [];
  let workspaceId = "";
  let owner;
  for (let i = 0; i < Math.max(...counts); i++) {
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
    await createAgent({ ...deps, agentTools }, owner, {
      name: "Atlas",
      description: "Latency probe",
      instructions: "Answer immediately in one sentence.",
      model: "gpt-5-mini",
    }),
  );
  browser = await chromium.launch({
    headless: true,
    args: [
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--renderer-process-limit=8",
      "--no-sandbox",
    ],
  });
  record(`${output}/metadata.jsonl`, {
    started: new Date().toISOString(),
    pid: process.pid,
    iterations,
    counts,
    rtts,
    steps: [...steps],
    streamLifetimeMs,
    node: process.version,
    postgresPort: new URL(stack.databaseUrl).port,
    valkeyPort: new URL(stack.redisUrl).port,
    stack: "reduced e2e",
    productionBuild: true,
  });
  for (const rtt of rtts) {
    const proxy = await startDelayProxy(stack.webUrl, rtt);
    proxies.push(proxy);
    for (let i = 0; i < 20; i++) {
      const began = epoch();
      const response = await fetch(`${proxy.url}/api/health`);
      await response.arrayBuffer();
      record(`${output}/network.jsonl`, { rtt, duration: epoch() - began });
    }
    for (const count of counts) {
      print(`Scenario: ${count} people, ${rtt} ms RTT`);
      const room = checked(await createRoom(deps, owner, { name: `Lab ${count} ${rtt}` }));
      for (const person of people.slice(1, count))
        checked(
          await addRoomMember(deps, owner, { roomId: room.id, eventId: randomUUID(), userId: person.id }, entryAccess),
        );
      checked(await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.id }));
      const roomId = `room_${room.id}`;
      const contexts = [];
      const pages = [];
      for (const person of people.slice(0, count)) {
        const context = await browser.newContext({ baseURL: proxy.url, viewport: { width: 1000, height: 760 } });
        contexts.push(context);
        await context.addCookies(person.cookies);
        await context.addInitScript(browserProbe);
        const page = await context.newPage();
        pages.push(page);
        try {
          await page.goto(`/rooms/${roomId}`);
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes("ERR_NETWORK_CHANGED")) throw error;
          record(`${output}/setup-errors.jsonl`, {
            count,
            rtt,
            stage: "untimed initial navigation",
            error: "ERR_NETWORK_CHANGED",
          });
          await page.goto(`/rooms/${roomId}`);
        }
        await page.getByRole("log", { name: "Conversation" }).waitFor();
        await waitMark(page, "m => m.kind === 'ready'");
      }
      const sender = pages[0];
      const receiverPage = pages.at(-1);
      const base = { count, rtt };
      const allMarks = async () => Promise.all(pages.map((page) => marks(page)));
      // Warm up the persisted message path; exclude it from measured samples.
      await api(sender, `/rooms/${roomId}/messages`, { eventId: randomUUID(), text: "Warmup" });
      for (let i = 0; i < iterations; i++) {
        if (steps.has("planned-close")) {
          // The server closes this tab's stream when its shortened lifetime ends; the client opens the next one.
          const before = (await marks(receiverPage)).length;
          const start = epoch();
          await receiverPage.waitForFunction(
            ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "ready"),
            { index: before },
            { timeout: streamLifetimeMs + 30000, polling: 10 },
          );
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "planned-close",
            i,
            start,
            userId: `user_${people[count - 1].id}`,
            marks: (await marks(receiverPage)).slice(before),
          });
        }
        if (steps.has("message")) {
          const token = `LAB${++sequence}`;
          const eventId = randomUUID();
          const start = epoch();
          await api(sender, `/rooms/${roomId}/messages`, { eventId, text: token });
          await Promise.all(pages.map((page) => waitMark(page, `m => m.kind === 'frame' && m.id === '${token}'`)));
          const snapshot = await allMarks();
          const end = epoch();
          // Each stream reads once more after delivering, to find the end of the log: the count of the statements
          // behind this message ends here, before the next step makes the subscriber read for something else.
          await delay(SETTLE_MS);
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "message",
            i,
            token,
            eventId,
            start,
            sender: snapshot[0],
            recipients: snapshot.map((list) => list.filter((m) => m.eventId === eventId || m.id === token)),
            end,
            settled: epoch(),
          });
        }
        let typingStart;
        if (steps.has("typing")) {
          const typingPage = pages[count > 1 ? 1 : 0];
          const typingBefore = (await marks(receiverPage)).length;
          typingStart = epoch();
          await api(typingPage, "/realtime/typing", { roomId, typing: true });
          if (count > 1 && typingPage !== receiverPage) {
            await receiverPage.waitForFunction(
              ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "room.typing" && m.typing.length > 0),
              { index: typingBefore },
            );
          }
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "typing",
            i,
            start: typingStart,
            marks: (await marks(receiverPage)).slice(typingBefore),
            observed: count > 1 && typingPage !== receiverPage,
          });
          await api(typingPage, "/realtime/typing", { roomId, typing: false });
        }
        if (steps.has("reconnect")) {
          // Force the actual application's reconnection path, retaining its seq and one-second retry.
          const reconnectBefore = (await marks(receiverPage)).length;
          const reconnectStart = await receiverPage.evaluate(() => {
            const source = window.lab.sources.at(-1);
            const start = performance.timeOrigin + performance.now();
            source.close();
            source.onerror?.(new Event("error"));
            return start;
          });
          const missedToken = `LAB${++sequence}`;
          const missedId = randomUUID();
          await api(sender, `/rooms/${roomId}/messages`, { eventId: missedId, text: missedToken });
          await receiverPage.waitForFunction(
            ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "ready"),
            { index: reconnectBefore },
          );
          await waitMark(receiverPage, `m => m.kind === 'frame' && m.id === '${missedToken}'`);
          await receiverPage.waitForFunction(
            ({ index }) =>
              window.lab.marks.slice(index).some((m) => m.kind === "room.presence" && m.present.length > 0),
            { index: reconnectBefore },
          );
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "reconnect",
            i,
            start: reconnectStart,
            token: missedToken,
            eventId: missedId,
            marks: (await marks(receiverPage)).slice(reconnectBefore),
          });
        }
        if (steps.has("optimistic")) {
          // Actual UI Enter -> existing optimistic pending bubble -> confirmed message.
          const optimisticToken = `LAB${++sequence}`;
          const optimisticBefore = (await marks(sender)).length;
          await sender.getByRole("textbox", { name: "Message", exact: true }).fill(optimisticToken);
          await sender.getByRole("textbox", { name: "Message", exact: true }).press("Enter");
          await waitMark(sender, `m => m.kind === 'frame' && m.id === '${optimisticToken}'`);
          await sender.waitForFunction(
            ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "fetch-end" && m.eventId),
            { index: optimisticBefore },
          );
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "optimistic",
            i,
            token: optimisticToken,
            marks: (await marks(sender)).slice(optimisticBefore),
          });
        }
        if (steps.has("agent")) {
          // Zero-wait fake at the provider network edge, all real scheduling, activities and output gate.
          answerId = `LAB${++sequence}`;
          modelCallAt = 0;
          const agentBefore = (await marks(receiverPage)).length;
          const agentStart = epoch();
          const requestId = randomUUID();
          const response = await api(sender, `/rooms/${roomId}/messages`, {
            eventId: requestId,
            text: `@Atlas probe ${i}`,
            mentions: [{ type: "agent", id: `agent_${agent.id}` }],
            mentionSpans: [{ type: "agent", id: `agent_${agent.id}`, start: 0, end: 6 }],
          });
          await waitMark(receiverPage, `m => m.kind === 'frame' && m.id === '${answerId}'`, 60000);
          // The returned message's next event is queued; find the run by reading real events.
          const history = await api(sender, `/rooms/${roomId}/events?after=${response.seq}&limit=20`);
          const queued = history.events.find(
            (event) => event.type === "run.state_changed" && event.payload.status === "queued",
          );
          const runId = queued?.payload.runId;
          let workflow;
          if (runId) {
            const history = await stack.temporal.client.workflow.getHandle(runId).fetchHistory();
            workflow = history.events
              ?.filter(
                (event) =>
                  event.eventType === 1 || event.eventType === 6 || event.eventType === 11 || event.eventType === 12,
              )
              .map((event) => ({
                type: event.eventType,
                at: Number(event.eventTime.seconds) * 1000 + Number(event.eventTime.nanos) / 1e6,
              }));
          }
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "agent",
            i,
            start: agentStart,
            requestId,
            modelCallAt,
            runId,
            workflow,
            token: answerId,
            marks: (await marks(receiverPage)).slice(agentBefore),
          });
        }
        if (steps.has("opening")) {
          // Cold document navigation with a warm HTTP asset cache: mounted conversation + composer + first frame.
          const cdp = await contexts.at(-1).newCDPSession(receiverPage);
          await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
          const navigationStart = epoch();
          await receiverPage.reload();
          await waitMark(receiverPage, "m => m.kind === 'useful-frame'");
          await waitMark(receiverPage, "m => m.kind === 'ready'");
          record(`${output}/baseline.jsonl`, {
            ...base,
            kind: "opening",
            i,
            start: navigationStart,
            marks: await marks(receiverPage),
          });
          await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
          await cdp.detach();
        }
        // Keep every signal of the single person's typing rate limit outside the next sample's two seconds.
        const elapsed = typingStart === undefined ? Number.POSITIVE_INFINITY : epoch() - typingStart;
        if (elapsed < 2050) await delay(2050 - elapsed);
        // Bound probe memory and evidence: measured marks have already been saved.
        // browserProbe holds the original array; clearing in place is required.
        for (const page of pages)
          await page.evaluate(() => {
            window.lab.marks.length = 0;
          });
        print(`Sample ${i + 1}/${iterations}: ${count} people, RTT ${rtt}`);
      }
      for (const context of contexts) await context.close();
    }
  }
  await delay(1000);
  // Written only after the last sample: a pass without it was interrupted, and the report leaves it out.
  record(`${output}/complete.json`, { finished: new Date().toISOString(), samples: iterations, counts, rtts });
} catch (error) {
  record(`${output}/failure.jsonl`, {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  warn(error);
  if (worker) warn(worker.output().slice(-4000));
  process.exitCode = 1;
} finally {
  await cleanup();
  print(`Cleanup complete. Results: ${output}`);
}
