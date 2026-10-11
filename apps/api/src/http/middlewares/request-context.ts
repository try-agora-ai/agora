import type { Deps } from "@agora/domain";
import { factory } from "../factory.ts";

/** Dá a cada requisição um id e um logger que o repete em toda linha. */
export const requestContext = (deps: Pick<Deps, "logger">) =>
  factory.createMiddleware(async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    c.set("logger", deps.logger.child({ requestId }));
    await next();
  });
