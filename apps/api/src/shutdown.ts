import { closeDb, type Deps, errorFields } from "@agora/domain";

type ClosableServer = { close(callback: (error?: Error) => void): unknown };

function closeServer(server: ClosableServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Stops the HTTP server, then closes Postgres and Redis, and returns the process exit code:
 * 0 when everything closed, 1 when something failed. It never rejects; each failure is logged.
 */
export async function shutdown(server: ClosableServer, deps: Pick<Deps, "db" | "redis" | "logger">): Promise<number> {
  let failed = false;
  const report = (dependency: string) => (error: unknown) => {
    failed = true;
    deps.logger.error("shutdown failed", { dependency, ...errorFields(error) });
  };

  // The connections close only after the server stops, so requests still in flight can finish.
  await closeServer(server).catch(report("http server"));
  await Promise.all([closeDb(deps.db).catch(report("postgres")), deps.redis.close().catch(report("redis"))]);
  return failed ? 1 : 0;
}
