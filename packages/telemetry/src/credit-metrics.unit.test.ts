import { expect, it } from "vitest";
import { recordCreditEntries } from "./credit-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: ledger entries are not counted by kind, or the count carries the workspace, an amount or anything else
it("each ledger entry is counted by its kind, and by nothing else", async () => {
  recordCreditEntries({ grant: 1 });
  recordCreditEntries({ debit: 2, expire: 1 });
  recordCreditEntries({});

  expect(await counted("agora.credit.entry.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{entry}",
      description: "Credit ledger entries written, by kind",
      points: [
        { attributes: { "agora.credit.entry.kind": "grant" }, value: 1 },
        { attributes: { "agora.credit.entry.kind": "debit" }, value: 2 },
        { attributes: { "agora.credit.entry.kind": "expire" }, value: 1 },
      ],
    },
  ]);
});
