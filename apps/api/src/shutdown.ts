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
 * Stops the HTTP server, then closes Postgres, Redis and the connection to Temporal, and returns the process exit
 * code: 0 when everything closed, 1 when something failed. It never rejects; each failure is logged.
 */
async function shutdown(
  server: Server,
  deps: Pick<
    Deps,
    | "db"
    | "redis"
    | "logger"
    | "runLauncher"
    | "toolOperations"
    | "draftRewriter"
    | "agentAssistant"
    | "routineScheduler"
    | "chatTurns"
  >,
): Promise<number> {
  let failed = false;
  const report = (dependency: string) => (error: unknown) => {
    failed = true;
    deps.logger.error("shutdown failed", { dependency, ...errorFields(error) });
  };

  // The connections close only after the server stops, so requests still in flight can finish.
  await closeServer(server).catch(report("http server"));
  await Promise.all([
    closeDb(deps.db).catch(report("postgres")),
    deps.redis.close().catch(report("redis")),
    deps.runLauncher.close().catch(report("temporal")),
    deps.chatTurns?.close().catch(report("temporal")),
    deps.toolOperations.close().catch(report("temporal")),
    deps.draftRewriter.close().catch(report("temporal")),
    deps.agentAssistant.close().catch(report("temporal")),
    deps.routineScheduler.close().catch(report("temporal")),
  ]);
  return failed ? 1 : 0;
}

type StartTimer = (ms: number, onExpire: () => void) => { cancel(): void };

// Unreferenced, so a pending deadline never keeps the process alive by itself.
const nodeTimer: StartTimer = (ms, onExpire) => {
  const handle = setTimeout(onExpire, ms);
  handle.unref();
  return { cancel: () => clearTimeout(handle) };
};

/**
 * Register before accepting connections, including TCP clients that have sent no HTTP request.
 * `startTimer` lets a test decide when the deadline passes.
 */
export function createShutdown(
  server: Server,
  deps: Pick<
    Deps,
    | "db"
    | "redis"
    | "logger"
    | "runLauncher"
    | "toolOperations"
    | "draftRewriter"
    | "agentAssistant"
    | "routineScheduler"
  >,
  timeoutMs = 10_000,
  startTimer: StartTimer = nodeTimer,
) {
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
    // One deadline also bounds dependencies that never finish closing.
    const timer = startTimer(timeoutMs, () => {
      deps.logger.warn("shutdown timed out", { timeoutMs, openConnections: connections.size });
      deadline.resolve(1);
    });
    closing = Promise.race([shutdown(server, deps), deadline.promise]).finally(() => timer.cancel());
    for (const [socket, active] of connections) {
      if (active === 0) socket.destroy();
    }
    return closing;
  };
}

export type SignalTarget = { on(signal: NodeJS.Signals, listener: () => void): unknown; exit(code: number): void };

/** Starts the shutdown on the first SIGTERM or SIGINT and exits with its code; later signals keep the first deadline. */
export function exitOnSignals(shutdown: () => Promise<number>, logger: Deps["logger"], target: SignalTarget = process) {
  let closing = false;
  const stop = (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    logger.info("shutting down", { signal });
    // shutdown() logs each failure and resolves with the exit code; the rejection handler covers what it could not foresee.
    void shutdown().then(
      (code) => target.exit(code),
      (error: unknown) => {
        logger.error("shutdown failed", errorFields(error));
        target.exit(1);
      },
    );
  };
  target.on("SIGTERM", () => stop("SIGTERM"));
  target.on("SIGINT", () => stop("SIGINT"));
}
