import { createServer } from "node:http";
import type { Deps } from "@agora/domain";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import type { loadConfig } from "./config.ts";
import { createShutdown, exitOnSignals, type SignalTarget } from "./shutdown.ts";
import { createBotAudioHost } from "./sockets/meeting-bot-audio.ts";

type ServerConfig = Pick<ReturnType<typeof loadConfig>, "host" | "port" | "fullErrorStack" | "shutdownTimeoutMs">;

/**
 * Starts the HTTP server on the configured address and stops it on SIGTERM or SIGINT within the configured deadline;
 * the returned server emits "listening" once it accepts connections.
 */
export function startServer(deps: Deps, config: ServerConfig, signals: SignalTarget = process) {
  const server = createServer(getRequestListener(createApp(deps, { fullErrorStack: config.fullErrorStack }).fetch));
  // Registered before listen(), so the shutdown tracks every connection, including idle ones (#27).
  exitOnSignals(createShutdown(server, deps, config.shutdownTimeoutMs), deps.logger, signals);
  // #1043 (voice latency): the meeting bots' audio sockets, where calls stream the agents' voice. An upgraded socket
  // has no request in flight, so the shutdown above ends it with the other idle connections.
  if (deps.calls?.audioSocket !== undefined) createBotAudioHost(deps).attach(server);
  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = address !== null && typeof address !== "string" ? address.port : config.port;
    deps.logger.info("api listening", { address: config.host, port });
  });
  return server;
}
