import { type Deps, errorFields } from "@agora/domain";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import { factory } from "./http/factory.ts";
import { requireAppOrigin } from "./http/middlewares/origin-check.ts";
import { requestContext } from "./http/middlewares/request-context.ts";
import { clientErrorProblem, problem } from "./http/problem.ts";
import { agentRoutes } from "./routes/agents.routes.ts";
import { authRoutes } from "./routes/auth.routes.ts";
import { collectionRoutes } from "./routes/collections.routes.ts";
import { exampleRoutes } from "./routes/example.routes.ts";
import { healthRoutes } from "./routes/health.routes.ts";
import { inviteRoutes } from "./routes/invites.routes.ts";
import { libraryRoutes } from "./routes/library.routes.ts";
import { meRoutes } from "./routes/me.routes.ts";
import { memberRoutes } from "./routes/members.routes.ts";
import { defaultRealtimeOptions, type RealtimeOptions, realtimeRoutes } from "./routes/realtime.routes.ts";
import { roomRoutes } from "./routes/rooms.routes.ts";
import { runRoutes } from "./routes/runs.routes.ts";
import { skillRoutes } from "./routes/skills.routes.ts";
import { toolRoutes } from "./routes/tools.routes.ts";
import { workspaceRoutes } from "./routes/workspaces.routes.ts";

/**
 * Builds the API. Routes stay chained: the client type (`AppType`) comes from the chain,
 * and a route registered outside it disappears from the web's typed client.
 */
export function createApp(deps: Deps, options: { fullErrorStack?: boolean; realtime?: Partial<RealtimeOptions> } = {}) {
  return factory
    .createApp()
    .use(
      secureHeaders({
        // Enable HSTS only once a TLS deployment exists (#32).
        strictTransportSecurity: false,
        xFrameOptions: "DENY",
        referrerPolicy: "strict-origin-when-cross-origin",
      }),
    )
    .use(requestContext(deps))
    .use(requireAppOrigin(deps))
    .notFound((c) => problem(c, { status: 404, code: "not_found", title: "Not found" }))
    .onError((error, c) => {
      if (error instanceof HTTPException && error.status >= 400 && error.status < 500) {
        return problem(c, clientErrorProblem(error.status));
      }
      const path = routePath(c, -1);
      c.get("logger").error("unhandled error", {
        ...errorFields(error, options),
        path: path === "/*" ? "unmatched" : path,
      });
      return problem(c, { status: 500, code: "internal_error", title: "Internal server error" });
    })
    .route("/health", healthRoutes(deps))
    .route("/example", exampleRoutes(deps))
    .route("/auth", authRoutes(deps))
    .route("/me", meRoutes(deps))
    .route("/workspaces", workspaceRoutes(deps))
    .route("/rooms", roomRoutes(deps))
    .route("/realtime", realtimeRoutes(deps, { ...defaultRealtimeOptions, ...options.realtime }))
    .route("/members", memberRoutes(deps))
    .route("/invites", inviteRoutes(deps))
    .route("/agents", agentRoutes(deps))
    .route("/collections", collectionRoutes(deps))
    .route("/library/tools", toolRoutes(deps))
    .route("/library/skills", skillRoutes(deps))
    .route("/library", libraryRoutes(deps))
    .route("/runs", runRoutes(deps));
}

export type AppType = ReturnType<typeof createApp>;
