import type { Logger } from "@agora/domain";
import { createFactory } from "hono/factory";

export type AppEnv = {
  Variables: {
    requestId: string;
    /** Logger that already carries the request id. */
    logger: Logger;
  };
};

export const factory = createFactory<AppEnv>();
