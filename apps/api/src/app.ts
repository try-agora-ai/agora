import { type Deps, errorFields } from "@agora/domain";
import { factory } from "./http/factory.ts";
import { requestContext } from "./http/middlewares/request-context.ts";
import { problem } from "./http/problem.ts";
import { exampleRoutes } from "./routes/example.routes.ts";
import { healthRoutes } from "./routes/health.routes.ts";

/**
 * Monta a API. As rotas ficam encadeadas: é da cadeia que sai o tipo do cliente (`AppType`),
 * e uma rota registrada fora dela some do cliente tipado da web.
 */
export function createApp(deps: Deps) {
  return factory
    .createApp()
    .use(requestContext(deps))
    .notFound((c) => problem(c, { status: 404, code: "not_found", title: "Not found" }))
    .onError((error, c) => {
      c.get("logger").error("unhandled error", errorFields(error));
      return problem(c, { status: 500, code: "internal_error", title: "Internal server error" });
    })
    .route("/health", healthRoutes(deps))
    .route("/example", exampleRoutes(deps));
}

export type AppType = ReturnType<typeof createApp>;
