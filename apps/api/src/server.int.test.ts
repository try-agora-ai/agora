import { once } from "node:events";
import { get } from "node:http";
import { connect, type Server } from "node:net";
import type { Deps } from "@agora/domain";
import { makeTestDeps } from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { type Env, loadConfig } from "./config.ts";
import { startServer } from "./server.ts";
import { fakeProcess } from "./testing/fake-process.ts";

const env = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  MICROSOFT_CLIENT_ID: "microsoft-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-secret",
  // Production, the default NODE_ENV, requires Resend; the test deps fake the email provider anyway.
  RESEND_API_KEY: "re_server_test_key",
  RESEND_FROM: "Ágora <no-reply@tryagora.ai>",
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** Starts the server as main.ts does, from the parsed environment; only the port is free, so tests do not collide. */
async function listening(extra: Env = {}, deps: Deps = makeTestDeps(), signals = fakeProcess()) {
  const server = startServer(deps, { ...loadConfig({ ...env, ...extra }), port: 0 }, signals);
  await once(server, "listening");
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server is not listening on a TCP port");
  return address.port;
}

/**
 * The shutdown ends Postgres: the test's own pool, with an idle connection for it to close. Not a database of its own
 * (#175): DROP DATABASE waits for a forced checkpoint, which under load outlasted the test's time limit.
 */
async function shutdownDeps() {
  const deps = makeTestDeps();
  await deps.db.$client.query("select 1");
  return deps;
}

/** The exit code, or "unbounded" when the process would still be running a second later. */
function exitWithin1s(signals: ReturnType<typeof fakeProcess>) {
  return Promise.race([signals.exited, once(AbortSignal.timeout(1_000), "abort").then(() => "unbounded")]);
}

/** The HTTP status, or the connection error code. Plain node:http: the test deps replace the global fetch with the OAuth fake. */
function statusOf(host: string, port: number) {
  return new Promise<number | string | undefined>((resolve) => {
    get({ host, port, path: "/health" }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", (error: NodeJS.ErrnoException) => resolve(error.code));
  });
}

// fails if: the API listens on a fixed IPv4 address, unreachable where the private network resolves it to IPv6
it("listens on IPv6 and IPv4 when HOST is not set", async () => {
  const port = await listening();

  expect(await statusOf("::1", port)).toBe(200);
  expect(await statusOf("127.0.0.1", port)).toBe(200);
});

// fails if: HOST is ignored and the address is hard-coded
it("listens only on the address HOST names", async () => {
  const port = await listening({ HOST: "127.0.0.1" });

  expect(await statusOf("127.0.0.1", port)).toBe(200);
  expect(await statusOf("::1", port)).toBe("ECONNREFUSED");
});

// fails if: the started server does not register the shutdown, or an idle connection keeps it open after SIGTERM
it("closes with an idle connection open and exits with code 0 on SIGTERM", async () => {
  const deps = await shutdownDeps();
  const signals = fakeProcess();
  const port = await listening({ HOST: "127.0.0.1" }, deps, signals);
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  const socketClosed = once(socket, "close");

  signals.send("SIGTERM");

  try {
    expect(await exitWithin1s(signals)).toBe(0);
    await socketClosed;
    expect(await statusOf("127.0.0.1", port)).toBe("ECONNREFUSED");
    expect(deps.db.$client.ended).toBe(true);
  } finally {
    socket.destroy();
  }
});

// fails if: the shutdown ignores SHUTDOWN_TIMEOUT_MS and waits for its default or another fixed deadline
it("ends the shutdown at the SHUTDOWN_TIMEOUT_MS deadline and exits with code 1", async () => {
  const deps = await shutdownDeps();
  const held = await deps.db.$client.connect(); // pool.end() waits for it, so only the deadline ends the shutdown
  const signals = fakeProcess();
  await listening({ HOST: "127.0.0.1", SHUTDOWN_TIMEOUT_MS: "150" }, deps, signals);

  signals.send("SIGTERM");

  try {
    expect(await exitWithin1s(signals)).toBe(1);
    expect(deps.logger.lines).toContainEqual(
      expect.objectContaining({ level: "warn", msg: "shutdown timed out", timeoutMs: 150 }),
    );
  } finally {
    held.release();
  }
});
