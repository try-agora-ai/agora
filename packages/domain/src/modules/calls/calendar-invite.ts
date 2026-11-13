// #1043 (F8): what the agent reads of a calendar invite (an iCalendar `.ics`, RFC 5545): the event's id and version,
// when it starts, who organizes it and who is invited, its title and its Google Meet link. A pure function: the text
// is never logged.

export type CalendarInvite = {
  method: "request" | "cancel";
  uid: string;
  sequence: number;
  title: string;
  startsAt: Date;
  organizerEmail: string | null;
  attendeeEmails: string[];
  meetingUrl: string | null;
  /** A series (RRULE) or one occurrence of it (RECURRENCE-ID): not supported yet. */
  recurring: boolean;
};

const MEET = /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/;

type Property = { name: string; params: Record<string, string>; value: string };

/** The lines of the calendar, unfolded: a line that starts with a space or a tab goes on the one before. */
function properties(ics: string): Property[] {
  const lines = ics.replace(/\r\n/g, "\n").split("\n");
  const unfolded: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else if (line.trim() !== "") {
      unfolded.push(line);
    }
  }
  return unfolded.flatMap((line) => {
    const colon = colonOutsideQuotes(line);
    if (colon < 0) return [];
    const [name = "", ...rest] = line.slice(0, colon).split(";");
    const params = Object.fromEntries(
      rest.map((param) => {
        const equals = param.indexOf("=");
        return [param.slice(0, equals).toUpperCase(), param.slice(equals + 1).replace(/^"|"$/g, "")];
      }),
    );
    return [{ name: name.toUpperCase(), params, value: line.slice(colon + 1) }];
  });
}

function colonOutsideQuotes(line: string): number {
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === '"') quoted = !quoted;
    else if (line[index] === ":" && !quoted) return index;
  }
  return -1;
}

const unescapeText = (value: string) =>
  value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");

const mailto = (value: string) => {
  const match = /mailto:(.+)/i.exec(value);
  return match?.[1] ? match[1].trim().toLowerCase() : null;
};

/** The offset of `timeZone` at the instant `utc`, in ms: what its wall clock reads minus UTC. */
function offsetMs(timeZone: string, utc: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utc));
  const part = (type: string) => Number(parts.find((one) => one.type === type)?.value ?? 0);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second")) - utc;
}

/** `20261113T150000Z`, or a wall-clock time in `TZID`; an all-day date has no time to join at. */
function instant(property: Property): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(property.value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, z] = match;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const zone = property.params.TZID;
  if (z === "Z" || zone === undefined) return new Date(wall);
  try {
    // Twice, so a time next to a change of daylight saving lands on the right side of it.
    const first = wall - offsetMs(zone, wall);
    return new Date(wall - offsetMs(zone, first));
  } catch {
    return null;
  }
}

/** The invite's one event, or null when the calendar has none we can join (no start time, no id). */
export function readCalendarInvite(ics: string): CalendarInvite | null {
  const all = properties(ics);
  const method = all
    .find((one) => one.name === "METHOD")
    ?.value.trim()
    .toUpperCase();
  const begin = all.findIndex((one) => one.name === "BEGIN" && one.value.trim().toUpperCase() === "VEVENT");
  if (begin < 0) return null;
  const end = all.findIndex(
    (one, index) => index > begin && one.name === "END" && one.value.trim().toUpperCase() === "VEVENT",
  );
  const event = all.slice(begin + 1, end < 0 ? undefined : end);
  const get = (name: string) => event.find((one) => one.name === name);
  const uid = get("UID")?.value.trim();
  const start = get("DTSTART");
  const startsAt = start ? instant(start) : null;
  if (!uid || startsAt === null) return null;
  const status = get("STATUS")?.value.trim().toUpperCase();
  const searchable = [
    get("X-GOOGLE-CONFERENCE")?.value,
    get("LOCATION")?.value,
    get("URL")?.value,
    get("DESCRIPTION")?.value,
  ].join(" ");
  return {
    method: method === "CANCEL" || status === "CANCELLED" ? "cancel" : "request",
    uid,
    sequence: Number(get("SEQUENCE")?.value ?? 0) || 0,
    title: unescapeText(get("SUMMARY")?.value ?? "").trim(),
    startsAt,
    organizerEmail: mailto(get("ORGANIZER")?.value ?? ""),
    attendeeEmails: event.flatMap((one) => (one.name === "ATTENDEE" ? (mailto(one.value) ?? []) : [])),
    meetingUrl: MEET.exec(unescapeText(searchable))?.[0] ?? null,
    recurring: get("RRULE") !== undefined || get("RECURRENCE-ID") !== undefined,
  };
}
