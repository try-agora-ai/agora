import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_TOOL_REQUEST_DECISION, METRIC_TOOL_REQUEST_DECISION_COUNT } from "./names.ts";

let decisions: Counter | undefined;

/**
 * #1405: counts an Owner's decision on an agent's request for a Tool by its result: `accepted`, `declined`, or the code
 * of the refusal. Nothing else: not the agent, the Tool, the Room nor the workspace (ADR-0014). How the requests
 * themselves end is the `request_tool` call's outcome, in `agora.tool.calls`.
 */
export function recordToolRequestDecision(result: string): void {
  // From the global provider: the one `startTelemetry` registers, or one that records nothing.
  decisions ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_TOOL_REQUEST_DECISION_COUNT, {
    unit: "{decision}",
    description: "Owners' decisions on agents' requests for a Tool, by result",
  });
  decisions.add(1, { [ATTR_AGORA_TOOL_REQUEST_DECISION]: result });
}
