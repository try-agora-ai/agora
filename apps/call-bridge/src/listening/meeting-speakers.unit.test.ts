import { expect, it } from "vitest";
import { meetingSpeakers } from "./meeting-speakers.ts";

const encode = (message: unknown) => new TextEncoder().encode(JSON.stringify(message));

/**
 * The gateway's clock runs 5 s behind the bridge's, and each message takes 40 ms to arrive: `at` is the gateway's
 * time, `receivedAt` the bridge's.
 */
function scene(events: Array<[at: number, name: string, speaking: boolean]>) {
  const speakers = meetingSpeakers();
  for (const [at, name, speaking] of events) {
    speakers.message(encode({ type: "speaking", at, name, speaking }), at + 5_000 + 40);
  }
  return (startedAt: number, endedAt: number) => speakers.nameOf({ startedAt, endedAt });
}

// fails if: a turn is named after someone who did not speak in it, the gateway's clock is taken for the bridge's, or a
// turn two people shared (or no one was seen speaking in) gets a name instead of none (#1255)
it.each<{ name: string; turn: [number, number]; expected: string | null }>([
  { name: "Ada alone through the turn", turn: [6_000, 8_000], expected: "Ada" },
  { name: "Bob alone, the turn's audio a little early", turn: [9_700, 12_000], expected: "Bob" },
  { name: "Ada, Bob starting just after", turn: [13_000, 15_000], expected: "Ada" },
  { name: "Bob mostly, Ada a moment", turn: [15_200, 17_200], expected: "Bob" },
  { name: "Ada and Bob for as long", turn: [17_000, 19_000], expected: null },
  { name: "no one seen speaking", turn: [25_000, 27_000], expected: null },
])("$name: $expected", ({ turn, expected }) => {
  // In the bridge's clock: Ada 6–8 s, Bob 10–12 s, Ada 13–15 s, Bob 15–19 s, and Ada again 17–19 s.
  const nameOf = scene([
    [1_000, "Ada", true],
    [3_000, "Ada", false],
    [5_000, "Bob", true],
    [7_000, "Bob", false],
    [8_000, "Ada", true],
    [10_000, "Ada", false],
    [10_000, "Bob", true],
    [12_000, "Ada", true],
    [14_000, "Ada", false],
    [14_000, "Bob", false],
  ]);
  expect(nameOf(turn[0], turn[1])).toBe(expected);
});

// fails if: someone who left the meeting while speaking is still taken as speaking, or a message that is not the
// gateway's breaks the timeline
it("stops someone speaking when they leave the meeting, and ignores what it cannot read", () => {
  const speakers = meetingSpeakers();
  speakers.message(encode({ type: "speaking", at: 1_000, name: "Ada", speaking: true }), 1_000);
  speakers.message(new TextEncoder().encode("not json"), 1_100);
  speakers.message(encode({ type: "speaking", at: 1_200 }), 1_200);
  speakers.message(encode({ type: "participants", at: 2_000, names: ["Bob"] }), 2_000);

  expect(speakers.nameOf({ startedAt: 1_000, endedAt: 2_000 })).toBe("Ada");
  expect(speakers.nameOf({ startedAt: 4_000, endedAt: 6_000 })).toBeNull();
});
