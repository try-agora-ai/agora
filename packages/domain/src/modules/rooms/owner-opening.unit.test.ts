import { expect, it } from "vitest";
import { isRepeatOpening } from "./owner-opening.ts";

const WINDOW_MS = 30 * 60_000;
const at = (iso: string) => new Date(iso);

// fails if: a reconnection inside the window records the opening again, or an opening after it is not recorded (#21)
it.each<{ name: string; last: Date | null; now: Date; expected: boolean }>([
  { name: "the first opening", last: null, now: at("2026-10-16T10:00:00.000Z"), expected: false },
  {
    name: "a reconnection a second later",
    last: at("2026-10-16T10:00:00.000Z"),
    now: at("2026-10-16T10:00:01.000Z"),
    expected: true,
  },
  {
    name: "an opening a millisecond before the window ends",
    last: at("2026-10-16T10:00:00.000Z"),
    now: at("2026-10-16T10:29:59.999Z"),
    expected: true,
  },
  {
    name: "an opening when the window ends",
    last: at("2026-10-16T10:00:00.000Z"),
    now: at("2026-10-16T10:30:00.000Z"),
    expected: false,
  },
  {
    name: "an opening the next day",
    last: at("2026-10-16T10:00:00.000Z"),
    now: at("2026-10-17T10:00:00.000Z"),
    expected: false,
  },
  {
    name: "a last opening dated after now, by the clock of another instance",
    last: at("2026-10-16T10:00:05.000Z"),
    now: at("2026-10-16T10:00:00.000Z"),
    expected: true,
  },
])("$name: repeat is $expected", ({ last, now, expected }) => {
  expect(isRepeatOpening(last, now, WINDOW_MS)).toBe(expected);
});
