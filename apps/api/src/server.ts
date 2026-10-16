import { createServer, type Server } from "node:http";
import type { Deps } from "@agora/domain";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import type { loadConfig } from "./config.ts";

type ServerConfig = Pick<ReturnType<typeof loadConfig>, "host" | "port" | "fullErrorStack">;

/**
 * Starts the HTTP server on the configured address; the returned server emits "listening" once it accepts connections.
 * `beforeListen` runs before the first connection can arrive, so the shutdown can track every connection (#27).
 */
export function startServer(deps: Deps, config: ServerConfig, beforeListen?: (server: Server) => void) {
  const server = createServer(getRequestListener(createApp(deps, { fullErrorStack: config.fullErrorStack }).fetch));
  beforeListen?.(server);
  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = address !== null && typeof address !== "string" ? address.port : config.port;
    deps.logger.info("api listening", { address: config.host, port });
  });
  return server;
}
