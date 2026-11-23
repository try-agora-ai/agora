// #1255 (ADR-0144): who speaks in an external meeting, as its gateway tells the call's room on the data topic
// `agora.meeting`: when each name shown there starts and stops speaking, by the gateway's clock. The meeting's audio is
// one track, of everyone; each of its turns is named after who was speaking while it lasted. Nothing of it is logged:
// the names are what the meeting shows, and stay in memory only while the call goes on.

/** The data topic the gateway tells who speaks on (ADR-0144). */
export const MEETING_TOPIC = "agora.meeting";

/** A turn of the meeting's track, by the bridge's clock, in ms. */
export type MeetingTurn = { startedAt: number; endedAt: number };

export type MeetingSpeakers = {
  /** A message of the gateway on `MEETING_TOPIC`, received at `receivedAt` (the bridge's clock); others are ignored. */
  message(payload: Uint8Array, receivedAt: number): void;
  /** The name shown for who said `turn`, or null when no one, or more than one person, was seen speaking in it. */
  nameOf(turn: MeetingTurn): string | null;
};

/**
 * How far around a turn someone's speaking still counts: the meeting's speaking indicator and our VAD do not mark the
 * same instant, and the turn's audio carries its onset.
 */
const TOLERANCE_MS = 500;
/** A name is given only when the next one spoke less than this part as long in the turn: else it is a doubt. */
const DOUBT_RATIO = 0.5;
/** Speaking older than this is forgotten: a turn is named seconds after it ends, never minutes. */
const KEEP_MS = 5 * 60_000;

type Interval = { name: string; from: number; to: number | null };

const decoder = new TextDecoder();

function read(payload: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(payload));
  } catch {
    return undefined;
  }
}

export function meetingSpeakers(): MeetingSpeakers {
  const intervals: Interval[] = [];
  /**
   * The gateway's clock to the bridge's: the least `receivedAt - at` seen, which is the clocks' difference plus the
   * quickest delivery. It only shrinks, so one slow message does not shift the timeline.
   */
  let offset: number | null = null;

  const speaking = (name: string) => intervals.find((one) => one.name === name && one.to === null);

  function forget(now: number) {
    while (intervals.length > 0 && (intervals[0]?.to ?? Number.POSITIVE_INFINITY) < now - KEEP_MS) intervals.shift();
  }

  return {
    message(payload, receivedAt) {
      const message = read(payload);
      if (message === null || typeof message !== "object" || !("type" in message) || !("at" in message)) return;
      if (typeof message.at !== "number") return;
      offset = Math.min(offset ?? Number.POSITIVE_INFINITY, receivedAt - message.at);
      const at = message.at + offset;
      if (message.type === "speaking" && "name" in message && "speaking" in message) {
        if (typeof message.name !== "string" || typeof message.speaking !== "boolean") return;
        const open = speaking(message.name);
        if (message.speaking && open === undefined) intervals.push({ name: message.name, from: at, to: null });
        if (!message.speaking && open !== undefined) open.to = at;
      }
      if (message.type === "participants" && "names" in message && Array.isArray(message.names)) {
        const present = new Set(message.names);
        // Someone who left while speaking stopped then.
        for (const one of intervals) if (one.to === null && !present.has(one.name)) one.to = at;
      }
      forget(receivedAt);
    },
    nameOf(turn) {
      const from = turn.startedAt - TOLERANCE_MS;
      const to = turn.endedAt + TOLERANCE_MS;
      const spoke = new Map<string, number>();
      for (const one of intervals) {
        const overlap = Math.min(to, one.to ?? to) - Math.max(from, one.from);
        if (overlap > 0) spoke.set(one.name, (spoke.get(one.name) ?? 0) + overlap);
      }
      const [first, second] = [...spoke].sort((a, b) => b[1] - a[1]);
      if (first === undefined) return null;
      if (second !== undefined && second[1] >= first[1] * DOUBT_RATIO) return null;
      return first[0];
    },
  };
}
