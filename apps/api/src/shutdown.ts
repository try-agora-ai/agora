import type { Server } from "node:http";
import type { Socket } from "node:net";
import { closeDb, type Deps, errorFields } from "@agora/domain";

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeIdleConnections();
  });
}

/**
 * Stops the HTTP server, then closes Postgres and Redis, and returns the process exit code:
 * 0 when everything closed, 1 when something failed. It never rejects; each failure is logged.
 */
async function shutdown(server: Server, deps: Pick<Deps, "db" | "redis" | "logger">): Promise<number> {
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

/** Register before accepting connections, including TCP clients that have sent no HTTP request. */
export function createShutdown(server: Server, deps: Pick<Deps, "db" | "redis" | "logger">, timeoutMs = 10_000) {
  const connections = new Map<Socket, number>();
  let closing: Promise<number> | undefined;
  server.on("connection", (socket) => {
    connections.set(socket, 0);
    socket.once("close", () => connections.delete(socket));
    if (closing !== undefined) socket.destroy();
  });
  server.prependListener("request", (request, response) => {
    const socket = request.socket;
    connections.set(socket, (connections.get(socket) ?? 0) + 1);
    response.once("finish", () => {
      const active = (connections.get(socket) ?? 1) - 1;
      connections.set(socket, active);
      if (closing !== undefined && active === 0) socket.destroySoon();
    });
  });
  return () => {
    if (closing !== undefined) return closing;
    const deadline = Promise.withResolvers<number>();
    // One unreferenced deadline also bounds dependencies that never finish closing.
    const timer = setTimeout(() => {
      deps.logger.warn("shutdown timed out", { timeoutMs, openConnections: connections.size });
      deadline.resolve(1);
    }, timeoutMs);
    timer.unref();
    closing = Promise.race([shutdown(server, deps), deadline.promise]).finally(() => clearTimeout(timer));
    for (const [socket, active] of connections) {
      if (active === 0) socket.destroy();
    }
    return closing;
  };
}
