import { operationSchemaProblem, type ToolServer } from "@agora/domain";
import { traceToolServerList } from "@agora/telemetry";

/**
 * #1402: the Tools' MCP servers as the Run Worker reaches them, with the read of their operations in a span of its own,
 * `tool_server.list`, as the API's (`apps/api/src/traced-tool-server.ts`): its outcome, how many operations and how
 * many no run can be offered; never the address, the token nor which operations. The Run Worker lists for a Tool of
 * OAuth (ADR-0077); its calls already have their span in the run (`execute_tool mcp`).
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
