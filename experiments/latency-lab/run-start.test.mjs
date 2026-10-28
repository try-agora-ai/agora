import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildReport } from "./report.mjs";

// fails if: the report merges commit-to-signal with child startup, drops token timings, or takes another run's span.
test("the run report separates launch, child startup and provider token timing by run", () => {
  const root = mkdtempSync(join(tmpdir(), "run-start-latency-"));
  const pass = join(root, "cycle");
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  const lines = (file, rows) => writeFileSync(file, rows.map(JSON.stringify).join("\n"));
  try {
    mkdirSync(pass);
    json(join(root, "run.json"), { directory: root, commit: "abc123", host: "test", cpus: "0", cpuCount: 1 });
    json(join(pass, "complete.json"), {});
    lines(join(pass, "metadata.jsonl"), [{ node: "v24", counts: [1], rtts: [100], steps: ["agent"], iterations: 20 }]);
    lines(
      join(pass, "baseline.jsonl"),
      Array.from({ length: 20 }, (_, i) => ({
        kind: "agent",
        count: 1,
        rtt: 100,
        i,
        start: 50,
        modelCallAt: 130,
        runId: `run_${i}`,
        requestId: `event_${i}`,
        token: "LAB1",
        workflow: [
          { type: 1, at: 100 },
          { type: 6, at: 110 },
          { type: 12, at: 120 },
        ],
        marks: [{ kind: "frame", id: "LAB1", at: 200 }],
      })),
    );
    lines(
      join(pass, "probe.jsonl"),
      Array.from({ length: 20 }, (_, i) => [
        { message: "room event appended", eventId: `event_${i}`, trace_id: `trace_${i}` },
        { kind: "sql", operation: "COMMIT", writer: true, trace_id: `trace_${i}`, at: 80 },
      ]).flat(),
    );
    json(
      join(pass, "spans.json"),
      Array.from({ length: 20 }, (_, i) => [
        { name: "run.commit_to_signal", runId: `run_${i}`, durationNanos: 9e6 },
        { name: "run.schedule_to_child", runId: `run_${i}`, durationNanos: 4e6 },
        {
          name: "chat gpt-5-mini",
          runId: `run_${i}`,
          durationNanos: 10e6,
          attributes: {
            "gen_ai.response.time_to_first_token": 0.002,
            "agora.gen_ai.time_to_last_token": 0.007,
          },
        },
      ])
        .flat()
        .concat([{ name: "run.commit_to_signal", runId: "another-run", durationNanos: 999e6 }]),
    );
    const report = buildReport([root]);
    for (const [name, expected] of [
      ["span run.commit_to_signal", "9,00"],
      ["span run.schedule_to_child", "4,00"],
      ["agent: commit → filho iniciado", "20,00"],
      ["agent: provider TTFT", "2,00"],
      ["agent: provider last token", "7,00"],
    ]) {
      const section = report.split(`### ${name}\n`)[1]?.split("###")[0];
      assert.ok(section?.includes(`| 1 | 100 | 20 | ${expected} | ${expected} | ${expected} |`), name);
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});
