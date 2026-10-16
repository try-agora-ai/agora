import type { Deps } from "@agora/domain";
import { traceRequest } from "@agora/telemetry";
import { routePath } from "hono/route";
import { factory } from "../factory.ts";

/**
 * Gives each request an id, returned in `x-request-id`, and a logger that repeats it on every
 * line. At the end it logs one line with method, route pattern, status and duration (no query string
 * and no body: Room content never goes to the logs). The request runs inside its trace's server span, so every line
 * it logs carries the trace (ADR-0032).
 */
export const requestContext = (deps: Pick<Deps, "logger">) =>
  factory.createMiddleware(async (c, next) => {
    const requestId = crypto.randomUUID();
    const logger = deps.logger.child({ requestId });
    c.set("requestId", requestId);
    c.set("logger", logger);
    c.header("x-request-id", requestId);

    const startedAt = performance.now();
    const route = () => {
      const path = routePath(c, -1);
      return path === "/*" ? undefined : path;
    };
    await traceRequest(
      c.req.method,
      async () => {
        await next();
        logger.info("request completed", {
          method: c.req.method,
          path: route() ?? "unmatched",
          status: c.res.status,
          durationMs: Math.round(performance.now() - startedAt),
        });
      },
      () => ({ route: route(), status: c.res.status }),
    );
  });
