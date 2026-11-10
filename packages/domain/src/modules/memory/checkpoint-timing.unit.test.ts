import { expect, it } from "vitest";
import { checkpointDelay } from "./checkpoint-timing.ts";

// fails if: a human-only conversation is never flushed without a Run
it("flushes human messages after ten minutes idle", () => {
  expect(checkpointDelay({ messages: 1, tokens: 10, firstAt: 0, lastAt: 0, publishedAt: null }, 600_000)).toBe(0);
});

// fails if: size triggers ignore coalescing, or a continuously active Room misses the daily deadline
it.each([
  [{ messages: 60, tokens: 10, firstAt: 0, lastAt: 1_800_000, publishedAt: 0 }, 1_800_000, 0],
  [{ messages: 1, tokens: 8_000, firstAt: 0, lastAt: 1_700_000, publishedAt: 0 }, 1_700_000, 100_000],
  [{ messages: 1, tokens: 10, firstAt: 0, lastAt: 86_400_000, publishedAt: 0 }, 86_400_000, 0],
  [{ messages: 0, tokens: 0, firstAt: 0, lastAt: 0, publishedAt: null }, 0, Infinity],
])("schedules checkpoint %#", (state, now, delay) => {
  expect(checkpointDelay(state, now)).toBe(delay);
});
