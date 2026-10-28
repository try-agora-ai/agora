import assert from "node:assert/strict";
import { test } from "node:test";
import { median } from "./measure-web-report.mjs";

// fails if: a noisy run or the input order changes the reported middle observation
test("median sorts observations numerically without changing the samples", () => {
  const samples = [110, 2, 9, 4, 8];
  assert.equal(median(samples), 8);
  assert.deepEqual(samples, [110, 2, 9, 4, 8]);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.throws(() => median([]), /finite/);
  assert.throws(() => median([NaN]), /finite/);
});

// fails if: a goal, profile, unit, unavailable metric or five-run median disappears from the report
test("table compares each five-run median with its goal and refuses incomplete runs", async () => {
  const { formatTable } = await import("./measure-web-report.mjs");
  const rows = [
    { label: "LCP entry", profile: "mobile", unit: "ms", goal: "<= 2500", samples: [8000, 6000, 7000, 5000, 9000] },
    { label: "CLS Room", profile: "desktop", unit: "score", goal: "<= 0.05", samples: [0.01, 0.03, 0.02, 0.04, 0] },
    { label: "Focus / axe", profile: "both", unit: "", goal: "trigger / 0 violations", manual: "Use test:e2e (#554)" },
  ];
  assert.equal(
    formatTable(rows),
    [
      "| Metric | Profile | Median (n=5) | Goal |",
      "| --- | --- | ---: | --- |",
      "| LCP entry | mobile | 7000.0 ms | <= 2500 |",
      "| CLS Room | desktop | 0.020 score | <= 0.05 |",
      "| Focus / axe | both | Use test:e2e (#554) | trigger / 0 violations |",
    ].join("\n"),
  );
  assert.throws(() => formatTable([{ ...rows[0], samples: [1, 2] }]), /five/);
});
