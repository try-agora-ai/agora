import { createJsonLogger } from "@agora/domain";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { every } from "./every.ts";

const HOUR = 60 * 60_000;
const FIRST = 30_000;

function memoryLogger() {
  const lines: Array<Record<string, unknown>> = [];
  return { lines, logger: createJsonLogger({ write: (line) => lines.push(JSON.parse(line)) }) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// fails if: the first sweep after the start waits the whole interval instead of the short first delay (#1383)
it("runs the first sweep after the short first delay, then at each interval", async () => {
  const { logger } = memoryLogger();
  let runs = 0;
  const stop = every(logger, { everyMs: HOUR, firstAfterMs: FIRST, failure: "sweep failed" }, async () => {
    runs += 1;
  });

  await vi.advanceTimersByTimeAsync(FIRST - 1);
  expect(runs).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(runs).toBe(1);
  await vi.advanceTimersByTimeAsync(HOUR - 1);
  expect(runs).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(runs).toBe(2);
  stop();
});

// fails if: a worker restarted more often than the interval never sweeps (#1383)
it("restarts more frequent than the interval still sweep once after each start", async () => {
  const { logger } = memoryLogger();
  let runs = 0;
  for (let start = 0; start < 5; start += 1) {
    const stop = every(logger, { everyMs: HOUR, firstAfterMs: FIRST, failure: "sweep failed" }, async () => {
      runs += 1;
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    stop();
  }
  expect(runs).toBe(5);
});

// fails if: a sweep that throws stops the schedule or escapes the scheduler (#1383)
it("a sweep that fails is logged and the next one still runs", async () => {
  const { logger, lines } = memoryLogger();
  let runs = 0;
  const stop = every(logger, { everyMs: HOUR, firstAfterMs: FIRST, failure: "credit sweep failed" }, async () => {
    runs += 1;
    if (runs === 1) throw new Error("database is down");
  });

  await vi.advanceTimersByTimeAsync(FIRST);
  expect(lines).toEqual([expect.objectContaining({ level: "error", msg: "credit sweep failed" })]);
  await vi.advanceTimersByTimeAsync(HOUR);
  expect(runs).toBe(2);
  expect(lines).toHaveLength(1);
  stop();
});

// fails if: a sweep is still scheduled after the worker stopped
it("a stopped schedule runs no more sweeps", async () => {
  const { logger } = memoryLogger();
  let runs = 0;
  const stop = every(logger, { everyMs: HOUR, firstAfterMs: FIRST, failure: "sweep failed" }, async () => {
    runs += 1;
  });
  stop();
  await vi.advanceTimersByTimeAsync(2 * HOUR);
  expect(runs).toBe(0);
});

// fails if: a billing sweep that found nothing to do leaves no line, so it cannot be told from one that never ran (#1383)
it("logs one line per sweep with its counts, also when it found nothing to do", async () => {
  const { logger, lines } = memoryLogger();
  const found = [2, 0];
  const stop = every(
    logger,
    { everyMs: HOUR, firstAfterMs: FIRST, failure: "top-up sweep failed", ran: "top-up sweep ran" },
    async () => ({ charged: found.shift() ?? null }),
  );

  await vi.advanceTimersByTimeAsync(FIRST + HOUR);
  expect(lines.map(({ level, msg, charged }) => ({ level, msg, charged }))).toEqual([
    { level: "info", msg: "top-up sweep ran", charged: 2 },
    { level: "info", msg: "top-up sweep ran", charged: 0 },
  ]);
  expect(lines.every((line) => typeof line.durationMs === "number")).toBe(true);
  stop();
});
