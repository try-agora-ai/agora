import type { ToolServer } from "@agora/domain";
import { traceToolServerList } from "@agora/telemetry";

/**
 * #382: the Tools' MCP servers with the read of their operations in a span of its own, `tool_server.list`, with its
 * outcome and count, and counted by outcome; never the address nor the token. The API only lists: the calls are the Run
 * Worker's (#384).
 */
export function tracedToolServer(server: ToolServer): ToolServer {
  return {
    listOperations: (access) => traceToolServerList(() => server.listOperations(access)),
    callOperation: (access, call) => server.callOperation(access, call),
  };
}
