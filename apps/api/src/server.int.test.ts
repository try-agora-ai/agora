import { once } from "node:events";
import { get } from "node:http";
import type { Server } from "node:net";
import { makeTestDeps } from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { type Env, loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

const env = {
  API_DATABASE_URL: "postgres://user:pass@db.internal:5432/agora_api",
  REDIS_URL: "redis://cache.internal:6379",
  BETTER_AUTH_SECRET: "a-secret-of-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "https://app.example.com/api/auth",
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  MICROSOFT_CLIENT_ID: "microsoft-id",
  MICROSOFT_CLIENT_SECRET: "microsoft-secret",
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** Starts the server as main.ts does, from the parsed environment; only the port is free, so tests do not collide. */
async function listening(extra: Env = {}) {
  const deps = makeTestDeps();
  const server = startServer(deps, { ...loadConfig({ ...env, ...extra }), port: 0 });
  await once(server, "listening");
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server is not listening on a TCP port");
  return address.port;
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
