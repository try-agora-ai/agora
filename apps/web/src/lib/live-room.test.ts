import { expect, it } from "vitest";
import { createLiveRoom } from "./live-room.ts";

// #467: who is typing and who is present, told to what shows them only when it changes.

const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";

/** The store, and how many times it told its listener. */
function watched() {
  const live = createLiveRoom();
  let told = 0;
  const stop = live.subscribe(() => {
    told += 1;
  });
  return { live, told: () => told, stop };
}

// fails if: a Room opens with somebody typing or present before the stream says so
it("a Room opens with nobody typing nor present", () => {
  const live = createLiveRoom();

  expect(live.typing()).toEqual([]);
  expect(live.agents()).toEqual([]);
  expect(live.present()).toEqual([]);
});

// fails if: someone typing is not told, or the same typing again is
it("a change of who is typing is told once; the same typing again is not", () => {
  const { live, told } = watched();

  live.setTyping(() => [{ type: "user", id: BEA }]);
  live.setTyping(() => [{ type: "user", id: BEA }]);

  expect(live.typing()).toEqual([{ type: "user", id: BEA }]);
  expect(told()).toBe(1);
});

// fails if: the next typing is not worked out from what is shown now
it("the next typing is worked out from who is typing now", () => {
  const { live } = watched();
  live.setTyping(() => [{ type: "agent", id: ATLAS }]);

  live.setTyping((shown) => [...shown, { type: "user", id: BEA }]);

  expect(live.typing()).toEqual([
    { type: "agent", id: ATLAS },
    { type: "user", id: BEA },
  ]);
});

// fails if: a change of who is present is not told, or the same people again are
it("a change of who is present is told once; the same people again are not", () => {
  const { live, told } = watched();

  live.setPresent([BEA]);
  live.setPresent([BEA]);

  expect(live.present()).toEqual([BEA]);
  expect(told()).toBe(1);
});

// fails if: a listener that stopped is still told
it("a listener that stopped listening is no longer told", () => {
  const { live, told, stop } = watched();

  stop();
  live.setPresent([BEA]);

  expect(told()).toBe(0);
});

// fails if: a person typing changes the agents working, or the agents working are not told apart from the people
it("the agents working change only when an agent starts or stops, not when a person types", () => {
  const live = createLiveRoom();
  live.setTyping(() => [{ type: "agent", id: ATLAS }]);
  const working = live.agents();

  live.setTyping((shown) => [...shown, { type: "user", id: BEA }]);

  expect(live.agents()).toBe(working);
  expect(working).toEqual([{ type: "agent", id: ATLAS }]);
  live.setTyping(() => [{ type: "user", id: BEA }]);
  expect(live.agents()).toEqual([]);
});
