import { expect, it } from "vitest";
import { closeDb, createDb } from "../../platform/db/create-db.ts";
import { makeTestDeps, unreachableRedis } from "../../testing/deps.ts";
import { tcpProxy } from "../../testing/tcp-proxy.ts";
import { testWorker } from "../../testing/worker.ts";
import { checkHealth } from "./check-health.ts";

// fails if: the probe reports a dependency as up without asking it, or healthy without both up
it("both dependencies answering makes the report healthy", async () => {
  const deps = makeTestDeps();

  expect(await checkHealth(deps)).toEqual({ healthy: true, postgres: "up", redis: "up" });
  expect(deps.logger.lines).toEqual([]);
});

// fails if: one dependency down still makes the report healthy, or the failure is not logged with its name
it("Redis refusing the connection is down, and the report is not healthy", async () => {
  const deps = makeTestDeps({ redis: unreachableRedis() });

  expect(await checkHealth(deps)).toEqual({ healthy: false, postgres: "up", redis: "down" });
  expect(deps.logger.lines).toEqual([
    expect.objectContaining({ level: "error", msg: "health check failed", dependency: "redis" }),
  ]);
});

// fails if: the probe waits for a dependency that hangs instead of giving up after timeoutMs (withTimeout removed)
it("Postgres that accepts the connection and never answers is down after timeoutMs", async () => {
  // Like `docker pause`: the TCP connection is accepted, and nothing ever comes back.
  const hanging = await tcpProxy(testWorker().databaseUrl, { beforeConnect: () => new Promise(() => undefined) });
  const db = createDb({ url: hanging.url });
  try {
    const deps = makeTestDeps({ db });
    let deadline: NodeJS.Timeout | undefined;
    const noAnswer = new Promise((resolve) => {
      deadline = setTimeout(resolve, 1_000, "no answer within 1s");
    });

    const report = await Promise.race([checkHealth(deps, { timeoutMs: 100 }), noAnswer]);
    clearTimeout(deadline);

    expect(report).toEqual({ healthy: false, postgres: "down", redis: "up" });
    expect(deps.logger.lines).toEqual([
      expect.objectContaining({ level: "error", msg: "health check failed", dependency: "postgres" }),
    ]);
  } finally {
    await hanging.close();
    await closeDb(db);
  }
});
