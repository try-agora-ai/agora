import type { Deps } from "@agora/domain";
import { factory } from "../factory.ts";

/**
 * Dá a cada requisição um id, devolvido em `x-request-id`, e um logger que o repete em toda
 * linha. Ao final registra uma linha com método, caminho, status e duração (sem query string
 * nem corpo: o conteúdo das Rooms não vai para os logs).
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
