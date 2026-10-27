import { type Counter, type Histogram, metrics } from "@opentelemetry/api";
import {
  ATTR_AGORA_ACTION_STATUS,
  ATTR_AGORA_APPROVAL_DECISION,
  METRIC_ACTION_COUNT,
  METRIC_APPROVAL_COUNT,
  METRIC_APPROVAL_WAIT,
} from "./names.ts";

let approvals: { count: Counter; wait: Histogram } | undefined;
let actions: Counter | undefined;

// From the global provider: the one `startTelemetry` registers, or one that records nothing.
const meter = () => metrics.getMeter("@agora/telemetry");

/**
 * #386: an approval a run asked the Room for was decided, by a person or by its expiry: counted by decision, and how
 * long it waited for it, in seconds. Nothing else: not the workspace, the Room, the run, the Tool nor an argument.
 */
export function recordApprovalDecision(decided: {
  decision: "approved" | "declined" | "expired";
  waitedMs: number;
}): void {
  approvals ??= {
    count: meter().createCounter(METRIC_APPROVAL_COUNT, {
      unit: "{approval}",
      description: "Approvals of the runs' writes decided, by decision: approved, declined or expired",
    }),
    wait: meter().createHistogram(METRIC_APPROVAL_WAIT, {
      unit: "s",
      description: "How long each approval of a run's write waited for its decision",
    }),
  };
  approvals.count.add(1, { [ATTR_AGORA_APPROVAL_DECISION]: decided.decision });
  approvals.wait.record(decided.waitedMs / 1000);
}

/** #386: an approved action ended, counted by how: executed, failed, interrupted or not allowed. */
export function recordActionEnd(status: "executed" | "failed" | "interrupted" | "not_allowed"): void {
  actions ??= meter().createCounter(METRIC_ACTION_COUNT, {
    unit: "{action}",
    description: "Approved actions of the runs that ended, by state",
  });
  actions.add(1, { [ATTR_AGORA_ACTION_STATUS]: status });
}
