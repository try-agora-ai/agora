import { expect, it } from "vitest";
import { RealtimeTyping } from "./realtime.ts";

// #522: the step of an agent's run on the typing line: its kind and the time since it started, nothing else.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const typing = (step: Record<string, unknown>) => ({ roomId: ROOM, typing: [{ type: "agent", id: ATLAS, step }] });

// fails if: a step of the model or of the gate is refused, or one carries anything but its kind and its time
it.each([
  ["searching_library", true],
  ["waiting_for_model", true],
  ["writing", true],
  ["checking_reply", true],
  ["writing_again", true],
  ["reading_reply", false],
])("a step %s is taken: %s", (kind, taken) => {
  expect(RealtimeTyping.safeParse(typing({ kind, elapsedMs: 3_000 })).success).toBe(taken);
});

// fails if: a step carries a piece of the reply, its length, or a time that is not a whole count of milliseconds
it.each([
  { kind: "writing", elapsedMs: 3_000, text: "The plan" },
  { kind: "writing", elapsedMs: 3_000, length: 42 },
  { kind: "writing", elapsedMs: -1 },
  { kind: "writing", elapsedMs: 1.5 },
])("a step %o is refused", (step) => {
  expect(RealtimeTyping.safeParse(typing(step)).success).toBe(false);
});
