/** Calendar dates use the reader's time zone and include the year only outside the current year (#462). */
export function formatDate(at: Date, now: Date = new Date(), style: "short" | "long" = "short"): string {
  return at.toLocaleDateString("en-US", {
    ...(style === "long" ? { weekday: "long", month: "long" } : { month: "short" }),
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function formatTime(at: Date, precise = false): string {
  return at.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...(precise ? { second: "2-digit" } : {}),
    hour12: true,
  });
}

export function formatDateTime(at: Date, now: Date = new Date()): string {
  return `${formatDate(at, now)}, ${formatTime(at)}`;
}
