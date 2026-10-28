import { formatDate } from "./date-format.ts";

// #92: the day of a message is the reader's, in the time zone of the browser, so "Today" is the day where they are.
const dayOf = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** What Conversation / Day separator says of the day of `at`: Today, Yesterday, or the weekday and the date. */
function dayLabel(at: Date, now: Date): string {
  const day = dayOf(at);
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "Yesterday";
  return formatDate(at, now, "long");
}

/**
 * The separators of a conversation, by the key of the item each one goes above: the first item, and every item whose
 * day is not the one of the item before it.
 */
export function dayBreaks<K>(items: ReadonlyArray<{ key: K; at: Date }>, now: Date): Map<K, string> {
  const breaks = new Map<K, string>();
  let previous: number | undefined;
  for (const { key, at } of items) {
    const day = dayOf(at);
    if (day !== previous) breaks.set(key, dayLabel(at, now));
    previous = day;
  }
  return breaks;
}
