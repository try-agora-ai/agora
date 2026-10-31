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

// fails if: a Room opened again keeps who typed or was present, or tells it when nobody was
it("reset leaves nobody typing nor present, and tells it only if somebody was", () => {
  const { live, told } = watched();
  live.reset();
  expect(told()).toBe(0);
  live.setTyping(() => [{ type: "user", id: BEA }]);
  live.setPresent([BEA]);

  live.reset();

  expect(live.typing()).toEqual([]);
  expect(live.present()).toEqual([]);
  expect(told()).toBe(4);
});

// fails if: a listener that stopped is still told
it("a listener that stopped listening is no longer told", () => {
  const { live, told, stop } = watched();

  stop();
  live.setPresent([BEA]);

  expect(told()).toBe(0);
});
