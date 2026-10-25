import { type Counter, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_TOOL_SERVER_OUTCOME,
  ATTR_AGORA_TOOL_SERVER_REQUEST,
  METRIC_TOOL_SERVER_CALL_COUNT,
} from "./names.ts";

let requests: Counter | undefined;

/** #382: a request to a Tool's MCP server, by what it asked and its outcome only (ADR-0014). */
export function recordToolServerRequest(request: "list", outcome: string): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  requests ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_TOOL_SERVER_CALL_COUNT, {
    unit: "{request}",
    description: "Requests to the MCP servers of the Tools, by request and outcome",
  });
  requests.add(1, { [ATTR_AGORA_TOOL_SERVER_REQUEST]: request, [ATTR_AGORA_TOOL_SERVER_OUTCOME]: outcome });
}
