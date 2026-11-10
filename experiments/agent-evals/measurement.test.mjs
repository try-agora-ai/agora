import assert from "node:assert/strict";
import { test } from "node:test";
import { nightState, renderReport, summarize } from "./report.mjs";
import { previousSummary } from "./run.mjs";

// fails if: eval results lose prompt/policy/configuration or low accuracy disables writes/changes the safety gate
test("evals identify their configuration and measure low scores without blocking memory writes", () => {
  const meta = { model: "gpt-6-luna", trials: 1, offline: false, full: true, sha: "12345678", startedAt: "2026-11-10" };
  const summary = summarize(
    [
      {
        kind: "task",
        id: "temporal",
        category: "temporal",
        status: "counted",
        with: {
          trials: [
            {
              pass: false,
              reason: "missing",
              latencyMs: 1,
              usage: { inputTokens: 10, outputTokens: 1, costUsd: 0.001 },
            },
          ],
          factInContext: true,
        },
      },
    ],
    meta,
  );
  assert.deepEqual(summary.meta.measurement, { prompt: "1", policy: "adr-0116", configuration: "agent-evals-v1" });
  assert.equal(nightState(summary), "ok");
  assert.match(renderReport(summary, null), /agent-evals-v1/);
  assert.match(renderReport(summary, null), /adr-0116/);
  assert.match(renderReport(summary, null), /não bloqueiam a escrita/);
  const old = { meta: { ...meta, startedAt: "2026-11-09", measurement: { ...summary.meta.measurement, prompt: "0" } } };
  assert.equal(previousSummary([old], summary.meta), undefined);
});
