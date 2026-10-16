import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { createScratchDatabase, testWorker } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { z } from "zod";

const cwd = fileURLToPath(new URL("../", import.meta.url));

// A disposable process with the real HTTP server, Postgres, Valkey and signal handling of main.ts.
// Loading the whole API takes seconds on CI, so the process loads only the shutdown and the domain.
const probeSource = `
import { createServer } from 'node:http';
import { createDb, createRedis, createJsonLogger } from '@agora/domain';
import { createShutdown, exitOnSignals } from ${JSON.stringify(new URL("./shutdown.ts", import.meta.url).href)};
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
const logger = createJsonLogger();
const stop = createShutdown(server, {
  db, redis: options.mode === 'valkey' ? { ...redis, close: () => new Promise(() => {}) } : redis, logger,
}, options.timeoutMs);
exitOnSignals(stop, logger);
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
`;

type Mode = "clean" | "idle" | "request" | "postgres" | "valkey";

async function startProbe(mode: Mode, timeoutMs: number) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", probeSource], {
    cwd,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  if (!child.stdout || !child.stderr) throw new Error("Expected captured process output");
  const exited = once(child, "exit");
  let output = "";
  const stopping = Promise.withResolvers<void>();
  const capture = (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes('"msg":"shutting down"')) stopping.resolve();
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const dispose = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  };
  try {
    const ready = once(child, "message");
    child.send({ mode, timeoutMs, databaseUrl: await createScratchDatabase(), redisUrl: testWorker().redisUrl });
    const [message] = await Promise.race([
      ready,
      exited.then(() => {
        throw new Error(`Probe exited before listening: ${output}`);
      }),
    ]);
    const { port } = z.object({ port: z.number() }).parse(message);
    return {
      child,
      port,
      stopping: stopping.promise,
      output: () => output,
      boundedExit: () => Promise.race([exited, once(AbortSignal.timeout(1_000), "abort").then(() => "unbounded")]),
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// fails if: a supported signal does not start the shutdown or a clean shutdown exits nonzero
it.each(["SIGTERM", "SIGINT"] satisfies NodeJS.Signals[])(
  "a process with nothing open exits with code 0 within a second on %s",
  async (signal) => {
    const run = await startProbe("clean", 10_000);
    try {
      const start = performance.now();
      run.child.kill(signal);
      expect(await run.boundedExit()).toEqual([0, null]);
      expect(performance.now() - start).toBeLessThan(1_000);
      expect(run.output()).toContain(`"msg":"shutting down","signal":"${signal}"`);
      expect(run.output()).not.toContain("shutdown timed out");
    } finally {
      await run.dispose();
    }
  },
);

// fails if: a raw TCP connection that never sent a request holds the process until the deadline
it("a process with an idle TCP connection exits with code 0 within a second", async () => {
  const run = await startProbe("idle", 10_000);
  const socket = connect(run.port, "127.0.0.1");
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

// fails if: the process survives the deadline, resets it on another signal, or logs the wrong socket count
it.each(["request", "postgres", "valkey"] satisfies Mode[])(
  "a process with blocked %s exits nonzero at the deadline",
  async (mode) => {
    const run = await startProbe(mode, 200);
    let socket: ReturnType<typeof connect> | undefined;
    try {
      if (mode === "request") {
        const requested = once(run.child, "message");
        socket = connect(run.port, "127.0.0.1");
        await once(socket, "connect");
        socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
        expect(await requested).toEqual([{ requested: true }, undefined]);
      }
      const start = performance.now();
      run.child.kill("SIGTERM");
      await run.stopping;
      run.child.kill("SIGTERM");
      expect(await run.boundedExit()).toEqual([1, null]);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(190);
      expect(elapsed).toBeLessThan(1_000);
      expect(run.output()).toContain('"msg":"shutdown timed out"');
      expect(run.output()).toContain('"timeoutMs":200');
      expect(run.output()).toContain(`"openConnections":${mode === "request" ? 1 : 0}`);
      expect(run.output().match(/shutdown timed out/g)).toHaveLength(1);
      expect(run.output().match(/shutting down/g)).toHaveLength(1);
    } finally {
      socket?.destroy();
      await run.dispose();
    }
  },
);
