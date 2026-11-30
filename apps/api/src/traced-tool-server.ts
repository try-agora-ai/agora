import { operationSchemaProblem, type ToolServer } from "@agora/domain";
import { traceToolServerList } from "@agora/telemetry";

/**
 * #382: the Tools' MCP servers with the read of their operations in a span of its own, `tool_server.list`, with its
 * outcome and count, and how many of them no run can be offered (#1402), and counted by outcome; never the address,
 * the token nor which operations. The API only lists: the calls are the Run
 * Worker's (#384).
 */
export function tracedToolServer(server: ToolServer): ToolServer {
  return {
    listOperations: (access) =>
      traceToolServerList(
        () => server.listOperations(access),
        (operations) => operations.filter((each) => operationSchemaProblem(each.inputSchema) !== null).length,
      ),
    callOperation: (access, call) => server.callOperation(access, call),
  };
}
