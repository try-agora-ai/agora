import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { createScratchDatabase, testWorker } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { z } from "zod";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const main = fileURLToPath(new URL("./main.ts", import.meta.url));

function launch(args: string[], env?: Record<string, string>) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  if (!child.stdout || !child.stderr) throw new Error("Expected captured process output");
  const exited = once(child, "exit");
  let output = "";
  const listening = Promise.withResolvers<void>();
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes('"msg":"api listening"')) listening.resolve();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  return {
    child,
    exited,
    output: () => output,
    async boundedExit() {
      return Promise.race([exited, once(AbortSignal.timeout(1_000), "abort").then(() => "unbounded")]);
    },
    // No startup budget of its own: loading the API takes about a second and longer under a parallel suite.
    async ready() {
      await Promise.race([
        listening.promise,
        exited.then(() => {
          throw new Error(`API exited before listening: ${output}`);
        }),
      ]);
    },
    async dispose() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    },
  };
}

async function startMain() {
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const address = reservation.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())));
  const run = launch([main], {
    PORT: String(address.port),
    API_DATABASE_URL: await createScratchDatabase(),
    REDIS_URL: testWorker().redisUrl,
    SHUTDOWN_TIMEOUT_MS: "200",
    BETTER_AUTH_SECRET: "test-secret-of-at-least-32-characters-long",
    BETTER_AUTH_URL: "http://web.test/api/auth",
    GOOGLE_CLIENT_ID: "test-id",
    GOOGLE_CLIENT_SECRET: "test-secret",
    MICROSOFT_CLIENT_ID: "test-id",
    MICROSOFT_CLIENT_SECRET: "test-secret",
  });
  try {
    await run.ready();
    return { run, port: address.port };
  } catch (error) {
    await run.dispose();
    throw error;
  }
}

// fails if: main does not register the shutdown lifecycle or exit on either supported signal
it.each(["SIGTERM", "SIGINT"] satisfies NodeJS.Signals[])(
  "the real API exits cleanly within a second on %s",
  async (signal) => {
    const { run } = await startMain();
    try {
      const start = performance.now();
      run.child.kill(signal);
      expect(await run.boundedExit()).toEqual([0, null]);
      expect(performance.now() - start).toBeLessThan(1_000);
      expect(run.output()).not.toContain("shutdown timed out");
    } finally {
      await run.dispose();
    }
  },
);

// fails if: main starts tracking after a TCP connection opens or leaves the idle socket alive
it("the real API closes a raw idle TCP socket and exits cleanly within a second", async () => {
  const { run, port } = await startMain();
  const socket = connect(port, "127.0.0.1");
  try {
    await once(socket, "connect");
    const closed = once(socket, "close");
    const start = performance.now();
    run.child.kill("SIGTERM");
    expect(await run.boundedExit()).toEqual([0, null]);
    await closed;
    expect(performance.now() - start).toBeLessThan(1_000);
  } finally {
    socket.destroy();
    await run.dispose();
  }
});

// The real HTTP server and database exercise blocked cleanup in a disposable child process.
const probeSource = `
import { createServer } from 'node:http';
import { createDb, createRedis, createJsonLogger } from '@agora/domain';
import { createShutdown } from ${JSON.stringify(new URL("./shutdown.ts", import.meta.url).href)};
const options = await new Promise(resolve => process.once('message', resolve));
const db = createDb({ url: options.databaseUrl });
const redis = createRedis({ url: options.redisUrl });
await db.$client.query('select 1');
await redis.ping();
if (options.mode === 'postgres') await db.$client.connect();
const server = createServer((_request, response) => {
  if (options.mode === 'request') process.send({ requested: true });
  else response.end('ok');
});
const stop = createShutdown(server, {
  db, redis: options.mode === 'valkey' ? { ...redis, close: () => new Promise(() => {}) } : redis,
  logger: createJsonLogger(),
}, 200);
process.on('SIGTERM', () => {
  process.send({ stopping: true });
  stop().then(code => process.exit(code));
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
`;

// fails if: the process survives the deadline, resets it on another signal, or logs the wrong socket count
it.each(["request", "postgres", "valkey"])("a process with blocked %s exits nonzero at the deadline", async (mode) => {
  const run = launch(["--input-type=module", "-e", probeSource]);
  let socket: ReturnType<typeof connect> | undefined;
  try {
    const ready = once(run.child, "message");
    run.child.send({ mode, databaseUrl: await createScratchDatabase(), redisUrl: testWorker().redisUrl });
    const [message] = await ready;
    const { port } = z.object({ port: z.number() }).parse(message);
    if (mode === "request") {
      const requested = once(run.child, "message");
      socket = connect(port, "127.0.0.1");
      await once(socket, "connect");
      socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
      expect(await requested).toEqual([{ requested: true }, undefined]);
    }
    const stopping = once(run.child, "message");
    const start = performance.now();
    run.child.kill("SIGTERM");
    await stopping;
    run.child.kill("SIGTERM");
    expect(await run.boundedExit()).toEqual([1, null]);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(190);
    expect(elapsed).toBeLessThan(1_000);
    expect(run.output()).toContain('"msg":"shutdown timed out"');
    expect(run.output()).toContain('"timeoutMs":200');
    expect(run.output()).toContain(`"openConnections":${mode === "request" ? 1 : 0}`);
    expect(run.output().match(/shutdown timed out/g)).toHaveLength(1);
  } finally {
    socket?.destroy();
    await run.dispose();
  }
});
