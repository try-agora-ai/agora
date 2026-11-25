import { expect, it } from "vitest";
import { agentsAreIdleInCall, spendVelocityReached } from "./can-fire-routine.ts";

// fails if: the detector pauses below the share of the pool, misses the share reached exactly, or pauses without a pool
it.each<{ name: string; spent: number; pool: number; percent: number; expected: boolean }>([
  { name: "nothing spent", spent: 0, pool: 10_000_000, percent: 20, expected: false },
  { name: "just below the share", spent: 1_999_999, pool: 10_000_000, percent: 20, expected: false },
  { name: "the share exactly", spent: 2_000_000, pool: 10_000_000, percent: 20, expected: true },
  { name: "past the share", spent: 9_000_000, pool: 10_000_000, percent: 20, expected: true },
  { name: "no pool", spent: 5_000, pool: 0, percent: 20, expected: false },
])("spendVelocityReached, $name: $expected", ({ spent, pool, percent, expected }) => {
  expect(spendVelocityReached({ spentMillicredits: spent, poolMillicredits: pool, poolPercent: percent })).toBe(
    expected,
  );
});

const at = (minute: number) => new Date(Date.UTC(2027, 0, 10, 9, minute));

// fails if: an agent leaves a call someone spoke in within the last 10 minutes, stays past them, or leaves a meeting
it.each<{ name: string; platform: string; heardAt: Date; now: Date; expected: boolean }>([
  { name: "spoken a minute ago", platform: "livekit", heardAt: at(0), now: at(1), expected: false },
  { name: "silent for 9 minutes", platform: "livekit", heardAt: at(0), now: at(9), expected: false },
  { name: "silent for 10 minutes", platform: "livekit", heardAt: at(0), now: at(10), expected: true },
  { name: "silent for an hour", platform: "livekit", heardAt: at(0), now: at(60), expected: true },
  { name: "an external meeting", platform: "google_meet", heardAt: at(0), now: at(60), expected: false },
])("agentsAreIdleInCall, $name: $expected", ({ platform, heardAt, now, expected }) => {
  expect(agentsAreIdleInCall({ platform, lastHeardAt: heardAt, now, idleMs: 10 * 60_000 })).toBe(expected);
});
