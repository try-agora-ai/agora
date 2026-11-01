import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { closeDb } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createShutdown, exitOnSignals } from "./shutdown.ts";
import { fakeProcess } from "./testing/fake-process.ts";

async function listeningServer() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

/**
 * Postgres and Valkey connected, as in production, for the shutdown to close. Postgres is the test's own pool, not a
 * database of its own (#175): DROP DATABASE waits for a forced checkpoint, which under load outlasted the time limit.
 */
async function connectedDeps() {
  const deps = makeTestDeps();
  await Promise.all([deps.db.$client.query("select 1"), deps.redis.ping()]);
  return deps;
}

// Stands in for the Node timer: the test sees each requested delay and decides when the deadline passes.
function fakeTimer() {
  const requested: number[] = [];
  const expirations: Array<() => void> = [];
  return {
    start: (ms: number, onExpire: () => void) => {
      requested.push(ms);
      let cancelled = false;
      expirations.push(() => {
        if (!cancelled) onExpire();
      });
      return { cancel: () => (cancelled = true) };
    },
    expire: () => {
      for (const onExpire of expirations.splice(0)) onExpire();
    },
    requested,
  };
}

async function isSettled(promise: Promise<unknown>) {
  let settled = false;
  void promise.finally(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
}

// fails if: a clean shutdown leaves something open or exits with a non-zero code
it("closes the server, Postgres and Redis and returns exit code 0", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();

  const code = await createShutdown(server, deps)();

  expect(code).toBe(0);
  expect(server.listening).toBe(false);
  expect(deps.db.$client.ended).toBe(true);
  await expect(deps.redis.ping()).rejects.toThrow("Redis is not connected");
  // fails if: the connection to Temporal, which launches runs (#18), stays open after the shutdown
  expect(deps.runLauncher.closed).toBe(true);
  expect(deps.logger.lines.filter((line) => line.level === "error")).toEqual([]);
});

// fails if: a failure while closing is swallowed, unlogged, or still exits with code 0
it("logs a failure to close Postgres, still closes Redis and returns exit code 1", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  await closeDb(deps.db); // a second end() on the same pool rejects

  const code = await createShutdown(server, deps)();

  expect(code).toBe(1);
  expect(server.listening).toBe(false);
  await expect(deps.redis.ping()).rejects.toThrow("Redis is not connected");
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "postgres" }),
  ]);
});

// fails if: the rewrites' connection to Temporal (#709, ADR-0084) failing to close goes unnoticed or unnamed
it("logs a failure to close the rewrites' connection to Temporal and returns exit code 1", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  deps.draftRewriter.close = () => Promise.reject(new Error("connection already closed"));

  const code = await createShutdown(server, deps)();

  expect(code).toBe(1);
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "temporal" }),
  ]);
});

// fails if: Metis's connection to Temporal (#761) failing to close goes unnoticed or unnamed
it("logs a failure to close Metis's connection to Temporal and returns exit code 1", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  deps.agentAssistant.close = () => Promise.reject(new Error("connection already closed"));

  const code = await createShutdown(server, deps)();

  expect(code).toBe(1);
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "temporal" }),
  ]);
});

// fails if: an HTTP server that cannot be closed goes unnoticed
it("logs a failure to close the HTTP server, still closes the connections and returns exit code 1", async () => {
  const server = createServer(); // never listening: close() reports ERR_SERVER_NOT_RUNNING
  const deps = await connectedDeps();

  const code = await createShutdown(server, deps)();

  expect(code).toBe(1);
  expect(deps.db.$client.ended).toBe(true);
  await expect(deps.redis.ping()).rejects.toThrow("Redis is not connected");
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "http server" }),
  ]);
});

// fails if: an idle TCP connection keeps the HTTP server open until the process is killed
it("closes an idle TCP connection without waiting for the shutdown deadline", async () => {
  const server = await listeningServer();
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  const deps = await connectedDeps();
  const stop = createShutdown(server, deps);
  const accepted = once(server, "connection");
  const socket = connect(address.port, "127.0.0.1");
  await Promise.all([once(socket, "connect"), accepted]);
  const closing = stop();
  try {
    const outcome = await Promise.race([
      closing.then(() => "closed"),
      once(AbortSignal.timeout(500), "abort").then(() => "deadline"),
    ]);
    expect(outcome).toBe("closed");
    expect(await closing).toBe(0);
  } finally {
    socket.destroy();
    server.closeAllConnections();
    await closing;
  }
});

// fails if: stopping HTTP cuts off a request or closes its dependencies before it finishes
it("lets an in-flight request finish before closing its dependencies", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const stop = createShutdown(server, deps);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  const received = Promise.withResolvers<ServerResponse>();
  server.on("request", (_request, response) => received.resolve(response));
  const socket = connect(address.port, "127.0.0.1");
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  await once(socket, "connect");
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
  const response = await received.promise;
  const closing = stop();
  try {
    expect(deps.db.$client.ended).toBe(false);
    expect(stop()).toBe(closing);
    response.end("completed before shutdown");
    expect(await closing).toBe(0);
    await once(socket, "close");
    expect(Buffer.concat(chunks).toString()).toContain("completed before shutdown");
    expect(deps.db.$client.ended).toBe(true);
  } finally {
    socket.destroy();
    server.closeAllConnections();
    await closing;
  }
});

// fails if: a request that never responds prevents the shutdown deadline, the deadline is not the configured one, or the open connection is hidden
it("returns exit code 1 and logs the connection count when a request outlives the configured deadline", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const timer = fakeTimer();
  const stop = createShutdown(server, deps, 200, timer.start);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  const received = once(server, "request");
  const socket = connect(address.port, "127.0.0.1");
  await once(socket, "connect");
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
  await received;
  const closing = stop();
  try {
    expect(timer.requested).toEqual([200]);
    expect(await isSettled(closing)).toBe(false);
    timer.expire();
    expect(await closing).toBe(1);
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ level: "warn", msg: "shutdown timed out", timeoutMs: 200, openConnections: 1 }),
    ]);
  } finally {
    socket.destroy();
    server.closeAllConnections();
    await closing;
  }
});

// fails if: the default Node timer waits longer than the configured deadline
it("ends the shutdown within the configured deadline on the real clock", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const held = await deps.db.$client.connect();
  const start = performance.now();
  const closing = createShutdown(server, deps, 200)();
  try {
    expect(await closing).toBe(1);
    const elapsed = performance.now() - start;
    // A timer never fires early, so twice the deadline or more always lands at 400 ms or later;
    // the 200 ms between the deadline and that bound absorb event loop delays on a busy CI runner.
    expect(elapsed).toBeGreaterThanOrEqual(199);
    expect(elapsed).toBeLessThan(400);
  } finally {
    held.release();
    await closing;
  }
});

// fails if: the deadline only covers HTTP and a checked-out Postgres connection stalls pool.end()
it("bounds Postgres cleanup with the same deadline after HTTP has closed", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const held = await deps.db.$client.connect();
  const timer = fakeTimer();
  const serverClosed = once(server, "close");
  const closing = createShutdown(server, deps, 200, timer.start)();
  try {
    await serverClosed;
    expect(await isSettled(closing)).toBe(false);
    timer.expire();
    expect(await closing).toBe(1);
    expect(timer.requested).toEqual([200]);
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ level: "warn", msg: "shutdown timed out", timeoutMs: 200, openConnections: 0 }),
    ]);
  } finally {
    held.release();
    await closing;
  }
});

// fails if: Valkey cleanup is left outside the deadline after HTTP and Postgres have finished
it("bounds a Valkey client that never finishes closing", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const release = Promise.withResolvers<void>();
  const redis = { ...deps.redis, close: () => release.promise };
  const timer = fakeTimer();
  const closing = createShutdown(server, { ...deps, redis }, 200, timer.start)();
  try {
    expect(await isSettled(closing)).toBe(false);
    timer.expire();
    expect(await closing).toBe(1);
    expect(timer.requested).toEqual([200]);
    expect(deps.db.$client.ended).toBe(true);
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ level: "warn", msg: "shutdown timed out", timeoutMs: 200, openConnections: 0 }),
    ]);
  } finally {
    release.resolve();
    await closing;
  }
});

// fails if: finishing one response destroys a socket with another pipelined request still running
it("preserves every in-flight request sharing one HTTP connection", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const stop = createShutdown(server, deps);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  const requests: ServerResponse[] = [];
  const bothReceived = Promise.withResolvers<void>();
  server.on("request", (_request, response) => {
    requests.push(response);
    if (requests.length === 2) bothReceived.resolve();
  });
  const socket = connect(address.port, "127.0.0.1");
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  await once(socket, "connect");
  socket.write("GET /first HTTP/1.1\r\nHost: localhost\r\n\r\nGET /second HTTP/1.1\r\nHost: localhost\r\n\r\n");
  await bothReceived.promise;
  const closing = stop();
  try {
    const [first, second] = requests;
    if (!first || !second) throw new Error("Expected two HTTP requests");
    const finished = once(first, "finish");
    first.end("first completed");
    await finished;
    expect(deps.db.$client.ended).toBe(false);
    second.end("second completed");
    expect(await closing).toBe(0);
    await once(socket, "close");
    expect(Buffer.concat(chunks).toString()).toContain("first completed");
    expect(Buffer.concat(chunks).toString()).toContain("second completed");
  } finally {
    socket.destroy();
    server.closeAllConnections();
    await closing;
  }
});

// fails if: a supported signal does not start the shutdown or a clean shutdown exits nonzero
it.each(["SIGTERM", "SIGINT"] satisfies NodeJS.Signals[])(
  "exits with code 0 after a clean shutdown on %s",
  async (signal) => {
    const server = await listeningServer();
    const deps = await connectedDeps();
    const target = fakeProcess();
    exitOnSignals(createShutdown(server, deps), deps.logger, target);

    target.send(signal);

    expect(await Promise.race([target.exited, once(AbortSignal.timeout(1_000), "abort").then(() => "unbounded")])).toBe(
      0,
    );
    expect(target.codes).toEqual([0]);
    expect(server.listening).toBe(false);
    expect(deps.logger.lines).toEqual([expect.objectContaining({ level: "info", msg: "shutting down", signal })]);
  },
);

// fails if: a second signal restarts the deadline, exits before it, or exits twice
it("keeps the first deadline when a second SIGTERM arrives during the shutdown", async () => {
  const server = await listeningServer();
  const deps = await connectedDeps();
  const timer = fakeTimer();
  const stop = createShutdown(server, deps, 200, timer.start);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  const received = once(server, "request");
  const socket = connect(address.port, "127.0.0.1");
  await once(socket, "connect");
  socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
  await received;
  const target = fakeProcess();
  exitOnSignals(stop, deps.logger, target);
  try {
    target.send("SIGTERM");
    target.send("SIGTERM");
    expect(timer.requested).toEqual([200]);
    expect(await isSettled(target.exited)).toBe(false);
    timer.expire();
    expect(await target.exited).toBe(1);
    expect(target.codes).toEqual([1]);
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ level: "info", msg: "shutting down", signal: "SIGTERM" }),
      expect.objectContaining({ level: "warn", msg: "shutdown timed out", timeoutMs: 200, openConnections: 1 }),
    ]);
  } finally {
    socket.destroy();
    server.closeAllConnections();
  }
});
