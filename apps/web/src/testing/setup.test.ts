import { getConfig } from "@testing-library/react";
import { expect, it } from "vitest";

// fails if: the screen tests go back to the 1 s default of findBy and waitFor, which a screen of the whole App
// outlasts when the machine is shared (#340)
it("findBy and waitFor wait up to 5 s for the screen", () => {
  expect(getConfig().asyncUtilTimeout).toBe(5_000);
});

// fails if: a test that replaces scrollIntoView leaves its version for the next ones, and an effect that returns what
// scrollIntoView answers, which fails in the browser, passes here (#420, #819). The order in this file stands for any
// two tests in one worker: `room-item-updates.test.tsx` before `room-settings.test.tsx`.
it("a test can replace scrollIntoView on the prototype", () => {
  Element.prototype.scrollIntoView = () => undefined;

  expect(document.body.scrollIntoView()).toBeUndefined();
});

it("the next test finds the version that answers a Promise", () => {
  expect(document.body.scrollIntoView()).toBeInstanceOf(Promise);
});
