import { metrics } from "@opentelemetry/api";
import {
  MEMORY_ATTRIBUTES as A,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_TOKEN_TYPE,
  MEMORY_METRICS as M,
} from "./names.ts";

const OPERATIONS = ["ADD", "REINFORCE", "SUPERSEDE", "RESOLVE", "NOOP"] as const;
const REASONS = [
  "unsupported",
  "ambiguous",
  "irrelevant",
  "sensitive",
  "noop",
  "no_explicit_assertion",
  "invalid_operation",
  "invalid_evidence",
  "excluded_evidence",
  "no_new_primary_evidence",
  "similar_candidate",
  "batch_full",
  "conflict_unresolved",
  "invalid_statement",
  "duplicate",
  "memory_full",
  "memory_off",
  "room_archived",
  "room_not_found",
  "memory_not_found",
  "stale_assertion",
  "assignee_not_found",
  "model_unavailable",
  "stale_batch",
] as const;
function choice(value: unknown, allowed: readonly string[]): string | undefined {
  return typeof value === "string" && allowed.includes(value) ? value : undefined;
}
let instruments: ReturnType<typeof createInstruments> | undefined;
function createInstruments() {
  const meter = metrics.getMeter("@agora/telemetry");
  return {
    operations: meter.createCounter(M.operations, { unit: "{operation}" }),
    batches: meter.createCounter(M.batches, { unit: "{batch}" }),
    coverage: meter.createHistogram(M.coverage, { unit: "{event}" }),
    lag: meter.createHistogram(M.lag, { unit: "s" }),
    saturation: meter.createCounter(M.saturation, { unit: "{inspection}" }),
    size: meter.createHistogram(M.size, {
      unit: "{unit}",
      description: "Items or estimated tokens, distinguished by measure",
    }),
    propagation: meter.createCounter(M.propagation, { unit: "{version}" }),
    invalidation: meter.createCounter(M.invalidation, {
      unit: "{observation}",
      description: "Read-time invalidation observations, not unique versions",
    }),
    alerts: meter.createCounter(M.alerts, { unit: "{observation}" }),
    usage: meter.createCounter(M.usage, { unit: "{call}" }),
    tokens: meter.createHistogram(M.tokens, { unit: "{token}" }),
    cost: meter.createHistogram(M.cost, { unit: "USD" }),
    lifecycle: meter.createCounter(M.lifecycle, { unit: "{operation}" }),
    quality: meter.createCounter(M.quality, { unit: "{assessment}" }),
    conflicts: meter.createCounter(M.conflicts, { unit: "{conflict}" }),
  };
}

const known = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function configuration(fields: Record<string, unknown>) {
  return {
    [ATTR_GEN_AI_REQUEST_MODEL]: choice(fields.model, ["gpt-6-luna"]) ?? "unknown",
    [A.prompt]: choice(fields.prompt, ["1", "2"]) ?? "unknown",
    [A.policy]: choice(fields.policy, ["adr-0116"]) ?? "unknown",
    [A.configuration]: choice(fields.configuration, ["room-maintenance-v1", "agent-evals-v1"]) ?? "unknown",
  };
}

/** ADR-0072/0116: consume committed domain reports through the logger port, never arbitrary log attributes. */
export function recordMemoryLog(message: string, fields: Record<string, unknown>): void {
  if (!message.startsWith("memory ") && message !== "room checkpoint") return;
  instruments ??= createInstruments();
  if (message === "memory maintenance") {
    const outcome = choice(fields.outcome, ["processed", "replayed", "retry"]);
    if (outcome)
      instruments.batches.add(1, {
        [A.outcome]: outcome,
        [A.reason]: outcome === "retry" ? (choice(fields.reason, REASONS) ?? "other") : "none",
      });
    if (known(fields.lagMs)) {
      instruments.lag.record(fields.lagMs / 1000);
      if (fields.lagMs > 86_400_000) instruments.alerts.add(1, { [A.reason]: "coverage_over_24h" });
    }
    for (const [key, measure] of [
      ["coveredEvents", "covered"],
      ["pendingEvents", "pending"],
    ] as const)
      if (known(fields[key])) instruments.coverage.record(fields[key], { [A.measure]: measure });
    return;
  }
  if (message === "memory hygiene" || message === "room checkpoint") {
    const measures =
      message === "memory hygiene"
        ? ["activeItems", "expiredItems", "futureItems", "suspendedItems", "conflictedItems"]
        : fields.outcome === "published"
          ? ["recordTokens", "summaryTokens"]
          : [];
    for (const measure of measures)
      if (known(fields[measure]))
        instruments.size.record(fields[measure], {
          [A.measure]: measure,
          [A.stage]: message === "memory hygiene" ? "hygiene" : "rendering",
        });
    if (typeof fields.saturated === "boolean") {
      instruments.saturation.add(1, { [A.outcome]: fields.saturated ? "saturated" : "available" });
      if (fields.saturated) instruments.alerts.add(1, { [A.reason]: "saturated" });
    }
    return;
  }
  if (message === "memory propagation") {
    if (fields.outcome === "processed" && known(fields.added))
      instruments.propagation.add(fields.added, { [A.outcome]: "processed" });
    return;
  }
  if (message === "memory invalidation") {
    const layer = choice(fields.layer, ["derivative", "checkpoint"]);
    if (layer && fields.outcome === "observed" && known(fields.count))
      instruments.invalidation.add(fields.count, { [A.stage]: layer });
    return;
  }
  if (message === "memory model usage") {
    const stage = choice(fields.stage, ["extractor", "verifier", "summary"]);
    if (!stage) return;
    const attributes = { ...configuration(fields), [A.stage]: stage };
    instruments.usage.add(1, {
      ...attributes,
      [A.cache]: known(fields.cacheReadTokens) && known(fields.cacheWriteTokens) ? "known" : "unknown",
      [A.cost]: known(fields.costUsd) ? "known" : "unknown",
    });
    for (const [field, type] of [
      ["inputTokens", "input"],
      ["outputTokens", "output"],
      ["cacheReadTokens", "cache_read"],
      ["cacheWriteTokens", "cache_write"],
    ] as const) {
      const value = fields[field];
      if (known(value)) instruments.tokens.record(value, { ...attributes, [ATTR_GEN_AI_TOKEN_TYPE]: type });
    }
    if (known(fields.costUsd)) instruments.cost.record(fields.costUsd, attributes);
    return;
  }
  if (message === "memory lifecycle") {
    const action = choice(fields.action, ["contested", "retracted", "erased"]);
    if (action) instruments.lifecycle.add(1, { [A.operation]: action });
    return;
  }
  if (message === "memory quality") {
    const source = choice(fields.source, ["sample", "verification", "eval"]);
    const verdict = choice(fields.verdict, ["supported", "unsupported", "ambiguous"]);
    if (source && verdict)
      instruments.quality.add(1, { [A.qualitySource]: source, [A.outcome]: verdict, ...configuration(fields) });
    return;
  }
  if (!["memory maintenance operation", "memory maintenance refusal", "memory admission"].includes(message)) return;
  const operation = choice(fields.operation, OPERATIONS) ?? (message === "memory admission" ? "ADD" : undefined);
  const outcome = choice(fields.outcome, ["admitted", "refused"]);
  if (!operation || !outcome) return;
  const reason = outcome === "admitted" ? "none" : (choice(fields.reason, REASONS) ?? "other");
  instruments.operations.add(1, {
    [A.operation]: operation,
    [A.outcome]: outcome,
    [A.reason]: reason,
    ...(fields.configuration !== undefined && configuration(fields)),
  });
  if (reason === "invalid_evidence") instruments.alerts.add(1, { [A.reason]: reason });
  if (outcome === "admitted" && fields.conflict === true) instruments.conflicts.add(1);
}
