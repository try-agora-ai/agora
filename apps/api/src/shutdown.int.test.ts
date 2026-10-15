import { createServer } from "node:http";
import { closeDb, createDb } from "@agora/domain";
import { createScratchDatabase, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { shutdown } from "./shutdown.ts";

async function listeningServer() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

async function connectedDb() {
  const db = createDb({ url: await createScratchDatabase() });
  await db.$client.query("select 1");
  return db;
}

// fails if: a clean shutdown leaves something open or exits with a non-zero code
it("closes the server, Postgres and Redis and returns exit code 0", async () => {
  const server = await listeningServer();
  const deps = makeTestDeps({ db: await connectedDb() });

  const code = await shutdown(server, deps);

  expect(code).toBe(0);
  expect(server.listening).toBe(false);
  expect(deps.db.$client.ended).toBe(true);
  await expect(deps.redis.ping()).rejects.toThrow("The client is closed");
  expect(deps.logger.lines.filter((line) => line.level === "error")).toEqual([]);
});

// fails if: a failure while closing is swallowed, unlogged, or still exits with code 0
it("logs a failure to close Postgres, still closes Redis and returns exit code 1", async () => {
  const server = await listeningServer();
  const db = await connectedDb();
  await closeDb(db); // a second end() on the same pool rejects
  const deps = makeTestDeps({ db });

  const code = await shutdown(server, deps);

  expect(code).toBe(1);
  expect(server.listening).toBe(false);
  await expect(deps.redis.ping()).rejects.toThrow("The client is closed");
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "postgres" }),
  ]);
});

// fails if: an HTTP server that cannot be closed goes unnoticed
it("logs a failure to close the HTTP server, still closes the connections and returns exit code 1", async () => {
  const server = createServer(); // never listening: close() reports ERR_SERVER_NOT_RUNNING
  const deps = makeTestDeps({ db: await connectedDb() });

  const code = await shutdown(server, deps);

  expect(code).toBe(1);
  expect(deps.db.$client.ended).toBe(true);
  await expect(deps.redis.ping()).rejects.toThrow("The client is closed");
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "shutdown failed", dependency: "http server" }),
  ]);
});
