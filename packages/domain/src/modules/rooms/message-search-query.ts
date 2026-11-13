/**
 * The search of messages as the person types it: words for the text search, and filters written as `name:value`
 * (`from:ana`, `in:#weekly-sync`, `after:2026-11-01`, `before:2026-11-13`, `on:2026-11-12`, `is:agent`, `is:person`).
 * A value with spaces goes in quotes (`from:"Ana Lima"`). A filter this does not know, or a date it cannot read, stays
 * in the text: it is what the person wrote.
 */
export type MessageSearchQuery = {
  /** What is searched in the text, with the syntax of `websearch_to_tsquery` (quotes, `or`, `-`). */
  text: string;
  /** The beginnings of the names of who wrote: people or agents. */
  from: string[];
  /** The beginnings of the names of the Rooms. */
  in: string[];
  /** From this day, inclusive (UTC). */
  after?: Date;
  /** Before this day, exclusive (UTC). */
  before?: Date;
  authorType?: "user" | "agent";
};

const FILTER = /(^|\s)(from|in|after|before|on|is):(?:"([^"]*)"|(\S+))/gi;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A day as `YYYY-MM-DD`, at the start of it in UTC; `undefined` for anything else. */
function dayOf(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const day = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value ? undefined : day;
}

export function parseMessageSearch(input: string): MessageSearchQuery {
  const query: MessageSearchQuery = { text: "", from: [], in: [] };
  const text = input.replace(FILTER, (whole, space: string, rawName: string, quoted?: string, bare?: string) => {
    const name = rawName.toLowerCase();
    const value = (quoted ?? bare ?? "").trim();
    switch (name) {
      case "from": {
        const who = value.replace(/^@/, "");
        if (who === "") return whole;
        query.from.push(who);
        return space;
      }
      case "in": {
        const where = value.replace(/^#/, "");
        if (where === "") return whole;
        query.in.push(where);
        return space;
      }
      case "after":
      case "before":
      case "on": {
        const day = dayOf(value);
        if (!day) return whole;
        if (name === "after") query.after = day;
        else if (name === "before") query.before = day;
        else {
          query.after = day;
          query.before = new Date(day.getTime() + DAY_MS);
        }
        return space;
      }
      default: {
        const type = value.toLowerCase();
        if (type === "agent") query.authorType = "agent";
        else if (type === "person" || type === "user") query.authorType = "user";
        else return whole;
        return space;
      }
    }
  });
  query.text = text.replace(/\s+/g, " ").trim();
  return query;
}

/** Whether there is anything to search: words, or at least one filter. */
export function searchesSomething(query: MessageSearchQuery): boolean {
  return (
    query.text !== "" ||
    query.from.length > 0 ||
    query.in.length > 0 ||
    query.after !== undefined ||
    query.before !== undefined ||
    query.authorType !== undefined
  );
}

/**
 * The text as the full-text search takes it: the last word, while the person still types it, is searched as the
 * beginning of a word (`launc` finds "launch"); the rest goes to `websearch_to_tsquery`. Only a word of letters and
 * digits becomes a prefix, so nothing typed changes the query's syntax. `either`: the words before end in `or`, so the
 * prefix is an alternative to them, as `websearch_to_tsquery` reads `or`.
 */
export function splitPrefix(text: string): { words: string; prefix: string | undefined; either: boolean } {
  const match = /(?:^|\s)([\p{L}\p{N}]+)$/u.exec(text);
  if (!match?.[1]) return { words: text, prefix: undefined, either: false };
  const before = text.slice(0, text.length - match[1].length).trim();
  const either = /(^|\s)or$/i.test(before);
  return {
    words: either ? before.slice(0, -2).trim() : before,
    prefix: match[1].toLowerCase(),
    either: either && before.length > 2,
  };
}
