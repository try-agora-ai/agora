import { type Counter, metrics } from "@opentelemetry/api";
import { ATTR_AGORA_CREDIT_ENTRY_KIND, METRIC_CREDIT_ENTRY_COUNT } from "./names.ts";

// ADR-0146: how many ledger entries each kind of movement writes, counted without the workspace or the amount.

let entries: Counter | undefined;

/** The entries one ledger movement wrote, by kind (`grant`, `debit`, `expire`…): no workspace nor amount (ADR-0014). */
export function recordCreditEntries(counts: Readonly<Record<string, number | undefined>>): void {
  entries ??= metrics.getMeter("@agora/telemetry").createCounter(METRIC_CREDIT_ENTRY_COUNT, {
    unit: "{entry}",
    description: "Credit ledger entries written, by kind",
  });
  for (const [kind, count] of Object.entries(counts)) {
    if (count) entries.add(count, { [ATTR_AGORA_CREDIT_ENTRY_KIND]: kind });
  }
}
