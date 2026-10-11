import type { Logger } from "@agora/domain";
import { createFactory } from "hono/factory";

export type AppEnv = {
  Variables: {
    requestId: string;
    /** Logger que já carrega o id da requisição. */
    logger: Logger;
  };
};

export const factory = createFactory<AppEnv>();
