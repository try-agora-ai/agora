import type { Deps } from "@agora/domain";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import type { loadConfig } from "./config.ts";

type ServerConfig = Pick<ReturnType<typeof loadConfig>, "host" | "port" | "fullErrorStack">;

/** Starts the HTTP server on the configured address; the returned server emits "listening" once it accepts connections. */
export function startServer(deps: Deps, config: ServerConfig) {
  return serve(
    {
      fetch: createApp(deps, { fullErrorStack: config.fullErrorStack }).fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      deps.logger.info("api listening", { address: info.address, port: info.port });
    },
  );
}
