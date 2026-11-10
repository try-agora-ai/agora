import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_MEMORY_SCOPE,
  ATTR_AGORA_TOOL_RESULT,
  ATTR_GEN_AI_TOOL_NAME,
  METRIC_MEMORY_RECALL,
  METRIC_RUN_CITATION_COUNT,
  METRIC_RUN_CITATION_DROPPED,
  METRIC_RUN_TOOL_CALL_COUNT,
} from "./names.ts";

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

let calls: Counter | undefined;
let citations: Counter | undefined;
let dropped: Counter | undefined;
let recalls: Histogram | undefined;

/**
 * #250: a call of a tool of a run, by the tool and by whether it gave the model something, nothing, or failed. #384:
 * the operations of the Tools count under `mcp`, by how they ended (`ok`, `needs_approval`, `token_refused`…).
 */
export function recordToolCall(tool: string, result: string): void {
  calls ??= meter().createCounter(METRIC_RUN_TOOL_CALL_COUNT, {
    unit: "{call}",
    description: "Calls of the tools of the runs, by tool and result",
  });
  calls.add(1, { [ATTR_GEN_AI_TOOL_NAME]: tool, [ATTR_AGORA_TOOL_RESULT]: result });
}

/**
 * #250: the citations of a reply posted, and the refs it marked that the run never received, dropped from it. A count
 * the model cites badly with shows in the second.
 */
export function recordReplyCitations(counts: { cited: number; dropped: number }): void {
  citations ??= meter().createCounter(METRIC_RUN_CITATION_COUNT, {
    unit: "{citation}",
    description: "Citations of the replies posted",
  });
  dropped ??= meter().createCounter(METRIC_RUN_CITATION_DROPPED, {
    unit: "{ref}",
    description: "Refs marked in a reply that the run never received, dropped from it",
  });
  citations.add(counts.cited);
  dropped.add(counts.dropped);
}

/** #986: a call that read the Room's history, by tool, with how many messages it gave the model. */
export function recordMemoryRecall(tool: string, results: number, asOf?: boolean, scope?: "room" | "my_rooms"): void {
  recalls ??= meter().createHistogram(METRIC_MEMORY_RECALL, {
    unit: "{message}",
    description: "Messages of the Room's history a run's call read, by tool",
  });
  recalls.record(results, {
    [ATTR_GEN_AI_TOOL_NAME]: tool,
    ...(asOf !== undefined && { as_of: asOf }),
    ...(scope ? { [ATTR_AGORA_MEMORY_SCOPE]: scope } : {}),
  });
}
