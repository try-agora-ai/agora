import type { Deps } from "@agora/domain";
import { factory } from "../factory.ts";

/**
 * Gives each request an id, returned in `x-request-id`, and a logger that repeats it on every
 * line. At the end it logs one line with method, path, status and duration (no query string
 * and no body: Room content never goes to the logs).
 */
export const requestContext = (deps: Pick<Deps, "logger">) =>
  factory.createMiddleware(async (c, next) => {
    const requestId = crypto.randomUUID();
    const logger = deps.logger.child({ requestId });
    c.set("requestId", requestId);
    c.set("logger", logger);
    c.header("x-request-id", requestId);

    const startedAt = performance.now();
    await next();
    logger.info("request completed", {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Math.round(performance.now() - startedAt),
    });
  });
