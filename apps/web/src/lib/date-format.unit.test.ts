import { afterEach, expect, it, vi } from "vitest";
import { dayOf } from "./collections.ts";
import { formatDate, formatDateTime, formatTime } from "./date-format.ts";

afterEach(() => vi.useRealTimers());

// fails if: Collections includes the year for a date in the reader's current year
it("omits the current year in Collections", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 28, 12));
  expect(dayOf(new Date(2026, 9, 24, 6, 5).toISOString())).toBe("Oct 24");
});

// fails if: any absolute format uses the host locale, loses another year, or uses a 24-hour clock
it.each([
  [new Date(2026, 9, 24, 0, 5, 9), "Oct 24", "Oct 24, 12:05 AM", "12:05 AM", "12:05:09 AM"],
  [new Date(2026, 9, 24, 12, 5, 9), "Oct 24", "Oct 24, 12:05 PM", "12:05 PM", "12:05:09 PM"],
  [new Date(2025, 9, 24, 18, 5, 9), "Oct 24, 2025", "Oct 24, 2025, 6:05 PM", "6:05 PM", "6:05:09 PM"],
  [new Date(2027, 0, 1, 6, 5, 9), "Jan 1, 2027", "Jan 1, 2027, 6:05 AM", "6:05 AM", "6:05:09 AM"],
] as const)(
  "formats %s in the reader's time zone with seconds only when precise",
  (at, date, dateTime, time, precise) => {
    const now = new Date(2026, 9, 28, 12);
    expect(formatDate(at, now)).toBe(date);
    expect(formatDateTime(at, now)).toBe(dateTime);
    expect(formatTime(at)).toBe(time);
    expect(formatTime(at, true)).toBe(precise);
  },
);

// fails if: moving the conversation's formatter changes its approved long separator or year rule
it("preserves long conversation dates", () => {
  const now = new Date(2026, 9, 28, 12);
  expect(formatDate(new Date(2026, 9, 24), now, "long")).toBe("Saturday, October 24");
  expect(formatDate(new Date(2025, 9, 24), now, "long")).toBe("Friday, October 24, 2025");
});

// fails if: the current year is captured at module load and stays stale across New Year
it("reads the current year on each call when the clock is not supplied", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59));
  const at = new Date(2026, 11, 31, 12);
  expect(formatDate(at)).toBe("Dec 31");
  expect(formatDateTime(at)).toBe("Dec 31, 12:00 PM");
  vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
  expect(formatDate(at)).toBe("Dec 31, 2026");
  expect(formatDateTime(at)).toBe("Dec 31, 2026, 12:00 PM");
});
