import type { Deps } from "@agora/domain";
import { factory } from "./http/factory.ts";
import { requestContext } from "./http/middlewares/request-context.ts";
import { healthRoutes } from "./routes/health.routes.ts";

// As rotas ficam encadeadas: é da cadeia que sai o tipo do cliente (`AppType`).
export function createApp(deps: Deps) {
  return factory.createApp().use(requestContext(deps)).route("/health", healthRoutes(deps));
}

export type AppType = ReturnType<typeof createApp>;
