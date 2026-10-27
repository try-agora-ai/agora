import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentFirstSignal, cells, completedPasses, deliveryQueries, plannedCloseToReady } from "./metrics.mjs";

const sql = (trace, began, operation) => ({ kind: "sql", trace_id: trace, began, at: began + 1, operation });
const delivered = (trace, at) => ({ kind: "domain", message: "room events delivered", trace_id: trace, at, seq: 7 });

// fails if: the count takes in the POST's own statements, another request's, or what ran before the notice or after
// the message settled.
test("counts only the statements the instance ran to deliver one message to its streams", () => {
  const probes = [
    { kind: "domain", message: "room event appended", trace_id: "post", eventId: "e1", seq: 7, roomId: "room_r" },
    { kind: "publish", trace_id: "post", seq: 7, began: 100, at: 101 },
    sql("sub", 90, "SELECT"),
    sql("post", 101, "INSERT"),
    sql("read", 105, "SELECT"),
    ...["BEGIN", "SELECT", "SELECT", "COMMIT", "BEGIN", "SELECT", "SELECT", "COMMIT"].map((op, i) =>
      sql("sub", 102 + i, op),
    ),
    { ...delivered("sub", 110), roomId: "room_r" },
    { ...delivered("sub", 111), roomId: "room_r" },
    { ...delivered("elsewhere", 112), roomId: "room_other" },
    sql("elsewhere", 113, "SELECT"),
    sql("sub", 300, "SELECT"),
  ];
  assert.deepEqual(deliveryQueries(probes, { eventId: "e1", settled: 200 }), { statements: 8, selects: 4 });
});

// fails if: a cell with fewer than 20 observations reaches the tables.
test("a cell with fewer than 20 observations is refused, not summarized", () => {
  const values = [
    ...Array.from({ length: 20 }, (_, i) => ({ metric: "m", count: 1, rtt: 100, value: i + 1 })),
    ...Array.from({ length: 19 }, (_, i) => ({ metric: "m", count: 50, rtt: 100, value: i + 1 })),
  ];
  const { accepted, refused } = cells(values);
  assert.deepEqual(accepted, [{ metric: "m", count: 1, rtt: 100, n: 20, p50: 10, p95: 19, p99: 20 }]);
  assert.deepEqual(refused, [{ metric: "m", count: 50, rtt: 100, n: 19 }]);
});

// fails if: a negative span between two clocks (a measurement error, never a real order) is summarized.
test("an observation below zero is invalid, and its cell is refused with how many were", () => {
  const values = Array.from({ length: 20 }, (_, i) => ({ metric: "m", count: 50, rtt: 100, value: i - 5 }));
  assert.deepEqual(cells(values), { accepted: [], refused: [{ metric: "m", count: 50, rtt: 100, n: 15, invalid: 5 }] });
});

// fails if: an interrupted or failed pass is read into the report.
test("a pass without its completion mark, or with a failure, is left out of the report", () => {
  const root = mkdtempSync(join(tmpdir(), "latency-lab-"));
  try {
    for (const [name, files] of [
      ["done", ["complete.json"]],
      ["interrupted", []],
      ["failed", ["complete.json", "failure.jsonl"]],
    ]) {
      mkdirSync(join(root, name));
      for (const file of files) writeFileSync(join(root, name, file), "{}\n");
    }
    assert.deepEqual(completedPasses(root), {
      accepted: [join(root, "done")],
      interrupted: [join(root, "failed"), join(root, "interrupted")],
    });
  } finally {
    rmSync(root, { recursive: true });
  }
});

// fails if: the planned close is taken from another person's stream or from a close the client asked for.
test("the planned close is the server's lifetime close of this person's stream, up to the new stream's ready", () => {
  const started = (requestId, userId) => ({ kind: "domain", message: "room subscription started", requestId, userId });
  const closed = (requestId, reason, at) => ({
    kind: "domain",
    message: "realtime stream closed",
    requestId,
    reason,
    at,
  });
  const probes = [
    started("q1", "user_u"),
    started("q2", "user_other"),
    started("q3", "user_u"),
    closed("q1", "lifetime", 1000),
    closed("q2", "lifetime", 1500),
    closed("q3", "client", 1600),
  ];
  const row = { userId: "user_u", start: 900, marks: [{ kind: "ready", at: 2100 }] };
  assert.equal(plannedCloseToReady(probes, row), 1100);
});

// fails if: the first sign of the agent ignores the working line, or a sample without it goes unnoticed.
test("the agent's first sign is the working line, or its answer when the line never showed", () => {
  const answer = { kind: "frame", id: "LAB9", at: 500 };
  assert.deepEqual(
    agentFirstSignal({ start: 100, token: "LAB9", marks: [{ kind: "agent-signal-frame", at: 300 }, answer] }),
    { ms: 200, answerFirst: false },
  );
  assert.deepEqual(agentFirstSignal({ start: 100, token: "LAB9", marks: [answer] }), { ms: 400, answerFirst: true });
});

// fails if: the former clock tolerance admits even a tiny negative duration, or a signed difference is refused.
test("all negative durations are refused while zero and the signed optimistic advantage remain valid", () => {
  for (const value of [-Number.EPSILON, -1, -2]) {
    assert.deepEqual(cells(Array.from({ length: 20 }, () => ({ metric: "m", count: 1, rtt: 0, value }))), {
      accepted: [],
      refused: [{ metric: "m", count: 1, rtt: 0, n: 0, invalid: 20 }],
    });
  }
  for (const [metric, value] of [
    ["m", 0],
    ["otimismo atual: vantagem sobre aguardar HTTP", -1],
  ]) {
    assert.deepEqual(cells(Array.from({ length: 20 }, () => ({ metric, count: 1, rtt: 0, value }))), {
      accepted: [{ metric, count: 1, rtt: 0, n: 20, p50: value, p95: value, p99: value }],
      refused: [],
    });
  }
});

// fails if: rotation is measured after closing the old socket instead of from the warning that starts the handoff.
test("a planned handoff is measured from its lifetime warning, before the old socket closes", () => {
  const probes = [
    { message: "room subscription started", requestId: "q1", userId: "user_u" },
    { message: "realtime stream rotating", requestId: "q1", reason: "lifetime", at: 1000 },
    { message: "realtime stream rotating", requestId: "q2", reason: "lifetime", at: 1050 },
    { message: "realtime stream closed", requestId: "q1", reason: "handoff", at: 1200 },
  ];
  let elapsed;
  assert.doesNotThrow(() => {
    elapsed = plannedCloseToReady(probes, { userId: "user_u", start: 900, marks: [{ kind: "ready", at: 1100 }] });
  });
  assert.equal(elapsed, 100);
});

// fails if: a slow replacement is measured from the grace deadline, hiding time already spent after the warning.
test("the warning remains the start when the old stream reaches its grace deadline before ready", () => {
  const probes = [
    { message: "room subscription started", requestId: "q1", userId: "user_u" },
    { message: "realtime stream rotating", requestId: "q1", reason: "lifetime", at: 1000 },
    { message: "realtime stream closed", requestId: "q1", reason: "lifetime", at: 2000 },
  ];
  assert.equal(
    plannedCloseToReady(probes, { userId: "user_u", start: 900, marks: [{ kind: "ready", at: 2100 }] }),
    1100,
  );
});
